import type { MessageCreateEvent } from "../../src/protocols/event/message";
import type { InteractionCreateEvent } from "../../src/protocols/event/interaction";
import type { BotEvents } from "../../src/protocols/events";
import type { SessionType } from "../../src/entity/session";
import { blocksToText, parseDiscordMessage, stripLeadingSelfMention, type DiscordCodecDeps, displayName } from "./codec";
import { PLATFORM } from "./constants";
import type { DiscordInteraction, DiscordMessage } from "./types";

/**
 * 平台事件 -> 框架事件
 *
 * Discord 的 Gateway dispatch 种类极多(reaction/typing/member/...), 框架协议
 * 当前建模了消息与按钮交互, 这里映射 `MESSAGE_CREATE` 与 `INTERACTION_CREATE`
 * (仅 type=3 MESSAGE_COMPONENT); 其余类型走逃生舱(`dispatchPlatformEvent`)
 * 原样转发, 由 `isModelledDispatch` 区分。
 *
 * 关于 `MESSAGE_DELETE`: 框架的 `message.delete` 事件要求 `operatorId`(谁撤的),
 * 而 Discord 的该事件只给 message_id/channel_id, 不带操作者。按适配器开发准则
 * ("必填字段给不出时丢弃该事件, 而不是派发残缺事件"), 这里不派发,
 * 也不从逃生舱二次转发 —— 等协议放宽该字段后再接入。
 */

/** 事件构建所需的上下文 */
export interface DiscordEventContext {
	/** 编解码依赖(平台标识转换) */
	codec: DiscordCodecDeps;
	/** 平台会话 id -> 框架会话 uuid */
	resolveSessionId: (type: SessionType, platformId: string) => string;
	/** 当前已知的机器人自身平台 id */
	selfId: string | null;
	/** 组装会话显示名(由频道缓存提供) */
	sessionName: (guildId: string | null, channelId: string) => string;
	/** 事件过滤配置 */
	options: DiscordEventOptions;
}

/** 事件过滤配置(来自插件配置) */
export interface DiscordEventOptions {
	/** 允许派发的会话类型 */
	sessionTypes: string[];
	/** 忽略机器人自身发出的消息 */
	ignoreSelf: boolean;
}

/**
 * 判断一个 dispatch 是否已被框架协议建模 —— 逃生舱转发边的判据。
 *
 * `MESSAGE_CREATE` 与 `INTERACTION_CREATE`(type=3) 已建模: 只有框架事件一条路,
 * 被过滤/缺字段丢弃时不该从逃生舱里漏出来二次现身。其余 dispatch(含
 * `MESSAGE_DELETE` —— 框架虽然建模了 `message.delete`, 但 Discord 载荷缺操作者
 * 字段, 见文件头注释)全部原样转发。
 */
export function isModelledDispatch(type: string): boolean {
	return type === "MESSAGE_CREATE" || type === "INTERACTION_CREATE";
}

/**
 * 把一个 dispatch 转换为框架事件
 * @returns 事件对象; 被过滤/不支持/字段缺失时为 `null`
 */
export function buildDiscordEvent(
	type: string,
	data: DiscordMessage | DiscordInteraction,
	ctx: DiscordEventContext
): BotEvents | null {
	if (type === "INTERACTION_CREATE") return buildInteractionCreate(data as DiscordInteraction, ctx);
	if (type !== "MESSAGE_CREATE") return null;
	return buildMessageCreate(data as DiscordMessage, ctx);
}

// -------------------- message.create --------------------

function buildMessageCreate(message: DiscordMessage, ctx: DiscordEventContext): BotEvents | null {
	// 系统消息(用户入服/boost 等, type 非 0/19)没有对话语义, 不派发
	const messageType = message.type;
	if (messageType !== undefined && messageType !== 0 && messageType !== 19) return null;

	// 私信场景 guild_id 缺失; 群聊(服务器频道)必带
	const guildId = typeof message.guild_id === "string" && message.guild_id ? message.guild_id : null;
	const sessionType: SessionType = guildId === null ? "private" : "channel";

	// 会话类型过滤
	if (!ctx.options.sessionTypes.includes(sessionType)) return null;

	const channelId = typeof message.channel_id === "string" ? message.channel_id : "";
	if (!channelId) return null;

	const messageId = typeof message.id === "string" ? message.id : "";
	if (!messageId) return null;

	const author = message.author ?? null;
	const senderPlatformId = typeof author?.id === "string" ? author.id : "";
	if (!senderPlatformId) return null;

	// 忽略机器人自己(webhook 消息的 author.id 不同于 Bot 用户, 不受影响)
	if (ctx.options.ignoreSelf && ctx.selfId !== null && senderPlatformId === ctx.selfId) {
		return null;
	}

	const parsed = parseDiscordMessage(message, ctx.codec);

	// 是否 @ 了本 Bot: 私聊没有 @ 语义, 恒为 false; 频道按原始 mention 块判断
	// (selfId 未知时无法判断, 统一按 false 处理)
	const selfUuid = ctx.selfId === null ? null : ctx.codec.resolveUserId(ctx.selfId);
	const mentionedSelf = sessionType === "channel"
		&& selfUuid !== null
		&& parsed.blocks.some((block) => block.type === "mention" && block.id === selfUuid);

	// 指令系统按纯文本前缀匹配: "@Bot /cmd" 的 @ 段必须先剥掉, 与 OneBot11 适配器同构
	const blocks = stripLeadingSelfMention(parsed.blocks, selfUuid);
	const text = blocksToText(blocks);

	const event: MessageCreateEvent = {
		type: "message.create",
		messageId,
		// Discord 用消息 id 作为引用凭证: 回复时把它放进 message_reference 即可
		quoteToken: messageId,
		senderId: ctx.codec.resolveUserId(senderPlatformId),
		senderName: pickSenderName(message, senderPlatformId),
		sessionType,
		sessionId: ctx.resolveSessionId(sessionType, channelId),
		sessionName: ctx.sessionName(guildId, channelId),
		text,
		richContent: blocks,
		mentionedSelf,
		time: parseTime(message.timestamp),
		platform: PLATFORM,
		extra: {
			guild_id: guildId,
			channel_id: channelId,
			author_id: senderPlatformId,
			webhook_id: message.webhook_id ?? null
		},
		source: message
	};

	// quote 可选字段: 没有引用就整个不填(exactOptionalPropertyTypes 下不能显式给 undefined)
	const quote = buildQuote(message, ctx);
	if (quote) event.quote = quote;

	return event;
}

// -------------------- interaction.create --------------------

/**
 * 构造 `interaction.create` 事件(按钮点击, type=3 MESSAGE_COMPONENT)
 *
 * Discord 的按钮没有独立的回传值字段, 路由键就写在 custom_id 里, 因此事件的
 * componentId 与 data 同值: 精确路由(on)与前缀路由(prefix)都能命中。
 * 下拉菜单等其余组件未建模, 返回 null 走逃生舱。
 * 互动凭证 token 放入 extra(interaction_token), 显式回应与兜底 ACK 都要用它。
 */
function buildInteractionCreate(data: DiscordInteraction, ctx: DiscordEventContext): BotEvents | null {
	if (data.type !== 3 || data.data?.component_type !== 2) return null;

	const interactionId = data.id;
	const customId = data.data.custom_id;
	const token = data.token;
	if (!interactionId || !customId || !token) return null;

	// 私信场景 guild_id 缺失; 群聊(服务器频道)必带
	const guildId = typeof data.guild_id === "string" && data.guild_id ? data.guild_id : null;
	const sessionType: SessionType = guildId === null ? "private" : "channel";
	if (!ctx.options.sessionTypes.includes(sessionType)) return null;

	const channelId = typeof data.channel_id === "string" ? data.channel_id : "";
	if (!channelId) return null;

	const senderPlatformId = data.member?.user?.id ?? data.user?.id ?? "";
	if (!senderPlatformId) return null;

	const messageId = data.message?.id;

	const event: InteractionCreateEvent = {
		type: "interaction.create",
		interactionId,
		componentId: customId,
		data: customId,
		senderId: ctx.codec.resolveUserId(senderPlatformId),
		senderName: data.member?.nick ?? displayName(data.member?.user) ?? displayName(data.user) ?? senderPlatformId,
		sessionType,
		sessionId: ctx.resolveSessionId(sessionType, channelId),
		sessionName: ctx.sessionName(guildId, channelId),
		time: Date.now(),
		platform: PLATFORM,
		extra: {
			interaction_id: interactionId,
			interaction_token: token,
			guild_id: guildId,
			channel_id: channelId
		},
		source: data
	};
	// 交互所在消息 Discord 恒有; 理论上缺失时不填(未知)
	if (messageId) event.messageId = messageId;

	return event;
}

/** 从引用消息构建 quote; 无 referenced_message 时为 undefined */
function buildQuote(message: DiscordMessage, ctx: DiscordEventContext): MessageCreateEvent["quote"] {
	const ref = message.referenced_message;
	if (!ref || typeof ref.id !== "string" || !ref.author?.id) return undefined;

	const refParsed = parseDiscordMessage(ref, ctx.codec);

	return {
		messageId: ref.id,
		text: blocksToText(refParsed.blocks),
		richContent: refParsed.blocks,
		senderId: ctx.codec.resolveUserId(ref.author.id),
		senderName: displayName(ref.author) ?? ref.author.id
	};
}

/** 展示名: 服务器昵称(member.nick) > 全局名 > 用户名 > 平台 id */
function pickSenderName(message: DiscordMessage, fallbackId: string): string {
	const author = message.author;
	const nick = typeof message.member?.nick === "string" ? message.member.nick : "";
	if (nick) return nick;
	const name = displayName(author);
	return name ?? fallbackId;
}

/** ISO 时间戳 -> ms; 解析失败退化为当前时间 */
function parseTime(timestamp: string | undefined): number {
	if (typeof timestamp === "string" && timestamp) {
		const value = Date.parse(timestamp);
		if (Number.isFinite(value)) return value;
	}
	return Date.now();
}
