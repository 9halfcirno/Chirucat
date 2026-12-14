import type { MessageCreateEvent, MessageDeleteEvent } from "../../src/protocols/event/message";
import type { MemberAddEvent, MemberRemoveEvent } from "../../src/protocols/event/member";
import type { SessionAddEvent, SessionRemoveEvent } from "../../src/protocols/event/session";
import type { BotEvents } from "../../src/protocols/events";
import type { SessionType } from "../../src/entity/session";
import { blocksToText, parseMessage, segmentsToParsed, stripLeadingSelfMention, type Ob11CodecDeps } from "./codec";
import { Ob11Connection } from "./connection";
import { PLATFORM } from "./constants";
import type { ContentFilter } from "./filters";
import type { IdentityCache } from "./identity";
import type { OneBotEvent, OneBotMessageEvent, OneBotMessageGet, OneBotNoticeEvent } from "./types";

/**
 * 平台事件 -> 框架事件
 *
 * 分拣规则:
 * - `message` / `message_sent` -> `message.create`
 * - `notice` 中的撤回类通知 -> `message.delete`
 * - `notice` 中的 `group_increase` / `group_decrease` -> `member.add` / `member.remove`;
 *   变更成员是 Bot 自身时映射为会话通知(`session.add` / `session.remove`)
 *
 * 撤回事件由本适配器承担: OneBot11 会下发撤回通知, 而官方 QQBot 接口没有对应事件。
 *
 * 成员通知的语义边界(OneBot11 标准字段的能给的都给, 给不了的缺省):
 * - 群通知不带昵称: `memberName` 仅用见过的昵称缓存兜底(真实见过的数据),
 *   没见过就缺省, 不拿平台 id 冒充昵称;
 * - `group_decrease` 按 `sub_type` 区分退出方式: `leave` -> leave,
 *   `kick` -> kick; `kick_me` 表示 Bot 被踢, 映射为 `session.remove`;
 * - `group_increase` 中 Bot 自身进群(`user_id` 等于 selfId)映射为 `session.add`。
 */

/** 事件构建所需的上下文 */
export interface Ob11EventContext {
	/** 编解码依赖(平台标识转换) */
	codec: Ob11CodecDeps;
	/** 平台会话 id -> 框架会话 uuid */
	resolveSessionId: (type: SessionType, platformId: string) => string;
	/** 昵称缓存 */
	identities: IdentityCache;
	/** 当前已知的机器人自身平台 id */
	selfId: string | null;
	/** 事件过滤配置 */
	options: Ob11EventOptions;
}

/** 事件过滤配置(来自插件配置) */
export interface Ob11EventOptions {
	/** 允许派发的会话类型 */
	sessionTypes: string[];
	/** 仅派发群聊中 @ 机器人的消息 */
	atOnly: boolean;
	/** 忽略机器人自身发出的消息 */
	ignoreSelf: boolean;
	/** 内容过滤器 */
	contentFilter: ContentFilter;
	/** 配置项 `contentFilter` */
	contentFilterEnabled: unknown;
	/** 配置项 `filterRules` */
	filterRules: unknown;
}

/**
 * 判断一个下行事件是否"未被建模" —— 逃生舱转发边的判据。
 *
 * 已建模的类型(`message` / `message_sent` / 撤回类 notice)只有一条路: 框架事件。
 * 它们被过滤或缺字段丢弃时**不应**从逃生舱里漏出来二次现身, 否则同一份数据
 * 有了两条到达消费者的路, 订阅方无法区分"平台没推"和"Bot 选择不看"。
 * 未建模的部分(`request` 类、成员增减等其余 notice)原样交给 `dispatchPlatformEvent`。
 * `meta_event`(心跳/生命周期)是传输层簿记, 连接层就已经掐掉, 不会走到这里。
 */
export function isUnmodelledEvent(event: OneBotEvent): boolean {
	const postType = (event as { post_type?: unknown }).post_type;
	if (postType === "message" || postType === "message_sent") return false;
	if (postType === "notice") {
		const noticeType = (event as { notice_type?: unknown }).notice_type;
		if (typeof noticeType !== "string") return true;
		// 已建模的 notice(撤回类 + 成员增减)只有框架事件一条路
		return RECALL_ROUTES[noticeType] === undefined && MEMBER_ROUTES[noticeType] === undefined;
	}
	return true;
}

/**
 * 把一个下行事件转换为框架事件
 * @returns 事件对象; 被过滤/不支持/字段缺失时为 `null`
 */
export async function buildOb11Event(event: OneBotEvent, ctx: Ob11EventContext, connecting: Ob11Connection): Promise<BotEvents | null> {
	switch ((event as { post_type?: unknown }).post_type) {
		case "message":
		case "message_sent":
			return await buildMessageEvent(event as OneBotMessageEvent, ctx, connecting);
		case "notice":
			return buildNoticeEvent(event as OneBotNoticeEvent, ctx);
		default:
			return null;
	}
}

// -------------------- message.create --------------------

async function buildMessageEvent(data: OneBotMessageEvent, ctx: Ob11EventContext, connecting: Ob11Connection): Promise<BotEvents | null> {
	const options = ctx.options;

	// message_sent 是机器人自己发出的消息(部分实现会回推)
	if (data.post_type === "message_sent" && options.ignoreSelf) return null;

	const messageType = data.message_type;
	if (messageType !== "private" && messageType !== "group") return null;

	// 会话类型过滤
	if (!options.sessionTypes.includes(messageType)) return null;

	const sessionType: SessionType = messageType === "group" ? "group" : "private";
	const rawSessionId = messageType === "group" ? data.group_id : data.user_id;
	if (rawSessionId === undefined || rawSessionId === null) return null;

	const senderPlatformId = data.user_id;
	if (senderPlatformId === undefined || senderPlatformId === null) return null;

	// 忽略机器人自己
	if (options.ignoreSelf && ctx.selfId !== null && String(senderPlatformId) === ctx.selfId) {
		return null;
	}

	const parsed = parseMessage(data.message, ctx.codec);

	// 是否 @ 了本 Bot: 私聊没有 @ 语义, 恒为 false; 群聊按 mention 段判断
	// (selfId 未知时无法判断, 统一按 false 处理)
	const selfUuid = ctx.selfId === null ? null : ctx.codec.resolveUserId(ctx.selfId);
	const mentionedSelf = sessionType === "group"
		&& selfUuid !== null
		&& parsed.blocks.some((block) => block.type === "mention" && block.id === selfUuid);

	// 指令系统按纯文本前缀匹配: 群里 "@Bot /cmd" 的 @ 段必须先剥掉,
	// 否则 text 是 "@<uuid> /cmd", 永远命中不了指令。
	const blocks = stripLeadingSelfMention(parsed.blocks, selfUuid);
	const text = blocksToText(blocks);

	// 仅 @ 机器人(只对群聊生效)
	if (options.atOnly && sessionType === "group") {
		if (ctx.selfId === null) return null;
		if (!mentionedSelf) return null;
	}

	// 内容过滤
	if (!options.contentFilter.allows(text, options.contentFilterEnabled, options.filterRules)) {
		return null;
	}

	const senderName = pickSenderName(data);
	ctx.identities.remember(String(senderPlatformId), senderName);

	const messageId = data.message_id === undefined || data.message_id === null
		? ""
		: String(data.message_id);

	const event: MessageCreateEvent = {
		type: "message.create",
		messageId,
		senderId: ctx.codec.resolveUserId(String(senderPlatformId)),
		senderName,
		sessionType,
		sessionId: ctx.resolveSessionId(sessionType, String(rawSessionId)),
		sessionName: data.group_name as string || "",
		text,
		richContent: blocks,
		mentionedSelf,
		// OneBot 用消息 id 作为引用凭证: 回复时把该 id 放进 reply 段即可
		quoteToken: messageId,
		time: typeof data.time === "number" ? data.time * 1000 : Date.now(),
		platform: PLATFORM,
		extra: {
			message_id: data.message_id,
			message_type: messageType,
			group_id: data.group_id,
			user_id: data.user_id,
			self_id: ctx.selfId,
			raw_message: data.raw_message,
			// 本条消息所回复的消息 id(来自 reply 段), 供插件按需取用
			reply_to_id: parsed.replyToId
		},
		source: data
	};

	if (typeof data.group_name === "string") {
		event.sessionName = data.group_name; // 一般的ob11扩展实现均带有该字段, 如napcat/snowluma
	}

	let quoteS = (Array.isArray(data.message) ? data.message.find(s => s.type === "reply") : null) || null;
	if (quoteS && quoteS.data?.id) {
		try {
			let quoted = await connecting.callApi<OneBotMessageGet>("get_msg", { message_id: quoteS.data?.id });
			let quote: MessageCreateEvent["quote"] = {
				messageId: String(quoted.message_id),
				text: Array.isArray(quoted.message) ? blocksToText(segmentsToParsed(quoted.message, ctx.codec).blocks) : quoted.message,
				richContent: Array.isArray(quoted.message) ? segmentsToParsed(quoted.message, ctx.codec).blocks : [{ type: "text", text: quoted.message }],
				senderId: ctx.codec.resolveUserId(String(quoted.sender.user_id ?? senderPlatformId)),
				senderName: quoted.sender.card ?? quoted.sender.nickname ?? senderName,
			}
			event.quote = quote;
		} catch (e) {
			// 没上报渠道, 静默丢失
		}
	}

	return event;
}

/** 昵称取值: 群名片优先于昵称, 都没有则退化为平台 id */
function pickSenderName(data: OneBotMessageEvent): string {
	const sender = data.sender;
	if (sender && typeof sender === "object") {
		if (sender.card) return String(sender.card);
		if (sender.nickname) return String(sender.nickname);
	}
	return String(data.user_id ?? "");
}

// -------------------- message.delete --------------------

/** 一类撤回通知的解析规则 */
interface RecallRoute {
	/** 该通知属于哪种会话 */
	sessionType: SessionType;
	/** 取平台会话 id */
	sessionId: (notice: OneBotNoticeEvent) => string | number | undefined;
	/** 取操作者平台 id */
	operatorId: (notice: OneBotNoticeEvent) => string | number | undefined;
}

/**
 * 撤回通知路由表: 键为 `notice_type`
 *
 * `group_recall` 是标准事件; `group_msg_delete` 是部分实现(NapCat 等)的别名,
 * 两者字段含义一致, 一并支持。`friend_recall` 为私聊撤回。
 */
export const RECALL_ROUTES: Record<string, RecallRoute> = {
	group_recall: {
		sessionType: "group",
		sessionId: (notice) => notice.group_id,
		operatorId: (notice) => notice.operator_id ?? notice.user_id
	},
	group_msg_delete: {
		sessionType: "group",
		sessionId: (notice) => notice.group_id,
		operatorId: (notice) => notice.operator_id ?? notice.user_id
	},
	friend_recall: {
		sessionType: "private",
		sessionId: (notice) => notice.user_id,
		operatorId: (notice) => notice.operator_id ?? notice.user_id
	}
};

function buildNoticeEvent(data: OneBotNoticeEvent, ctx: Ob11EventContext): BotEvents | null {
	const noticeType = data.notice_type ?? "";

	const recallRoute = RECALL_ROUTES[noticeType];
	if (recallRoute) return buildRecallEvent(data, recallRoute, ctx);

	const memberRoute = MEMBER_ROUTES[noticeType];
	if (memberRoute) return buildMemberNoticeEvent(data, memberRoute, ctx);

	return null;
}

function buildRecallEvent(
	data: OneBotNoticeEvent,
	route: RecallRoute,
	ctx: Ob11EventContext
): MessageDeleteEvent | null {
	const messageId = data.message_id;
	if (messageId === undefined || messageId === null) return null;

	const rawSessionId = route.sessionId(data);
	if (rawSessionId === undefined || rawSessionId === null) return null;

	const rawOperatorId = route.operatorId(data);
	if (rawOperatorId === undefined || rawOperatorId === null) return null;

	const operatorPlatformId = String(rawOperatorId);

	const event: MessageDeleteEvent = {
		type: "message.delete",
		messageId: String(messageId),
		operatorId: ctx.codec.resolveUserId(operatorPlatformId),
		// 通知事件不带昵称: 用见过的昵称兜底, 再退化为平台 id(比空字符串可读)
		operatorName: ctx.identities.get(operatorPlatformId) ?? operatorPlatformId,
		sessionType: route.sessionType,
		sessionId: ctx.resolveSessionId(route.sessionType, String(rawSessionId)),
		time: typeof data.time === "number" ? data.time * 1000 : Date.now(),
		platform: PLATFORM,
		extra: {
			notice_type: data.notice_type,
			message_id: data.message_id,
			group_id: data.group_id,
			user_id: data.user_id,
			operator_id: data.operator_id
		},
		source: data
	};

	return event;
}

// -------------------- member.add / member.remove / session.add / session.remove --------------------

/** 一类成员通知的解析规则 */
interface MemberRoute {
	/** 取变更成员平台 id */
	userId: (notice: OneBotNoticeEvent) => string | number | undefined;
	/** 取操作者平台 id(邀请者/执行者), 可能缺省 */
	operatorId: (notice: OneBotNoticeEvent) => string | number | undefined;
	/** 退出方式(仅 decrease): 按 sub_type 判别 */
	reason: (notice: OneBotNoticeEvent) => MemberRemoveEvent["reason"] | undefined;
}

/**
 * 成员通知路由表: 键为 `notice_type`
 *
 * `group_increase` / `group_decrease` 是标准事件; 变更成员是 Bot 自身时
 * 不走本表产成员通知, 而是映射为会话通知(见 buildMemberNoticeEvent)。
 */
export const MEMBER_ROUTES: Record<string, MemberRoute> = {
	group_increase: {
		userId: (notice) => notice.user_id,
		operatorId: (notice) => notice.operator_id,
		reason: () => undefined
	},
	group_decrease: {
		userId: (notice) => notice.user_id,
		operatorId: (notice) => notice.operator_id,
		reason: (notice) => notice.sub_type === "kick"
			? "kick"
			: notice.sub_type === "leave" ? "leave" : undefined
	}
};

function buildMemberNoticeEvent(
	data: OneBotNoticeEvent,
	route: MemberRoute,
	ctx: Ob11EventContext
): BotEvents | null {
	// 成员通知只存在于群聊
	if (!ctx.options.sessionTypes.includes("group")) return null;

	const rawGroupId = data.group_id;
	if (rawGroupId === undefined || rawGroupId === null) return null;

	const rawUserId = route.userId(data);
	if (rawUserId === undefined || rawUserId === null) return null;

	const time = typeof data.time === "number" ? data.time * 1000 : Date.now();
	const isSelf = ctx.selfId !== null && String(rawUserId) === ctx.selfId;

	if (isSelf) {
		// Bot 自身进出群: 会话生命周期通知, 不产生成员通知
		const sessionBase = {
			sessionType: "group" as const,
			sessionId: ctx.resolveSessionId("group", String(rawGroupId)),
			time,
			platform: PLATFORM,
			source: data
		};

		if (data.notice_type === "group_increase") {
			const added: SessionAddEvent = { type: "session.add", ...sessionBase };
			const rawOperatorId = route.operatorId(data);
			if (rawOperatorId !== undefined && rawOperatorId !== null) {
				added.operatorId = ctx.codec.resolveUserId(String(rawOperatorId));
			}
			return added;
		}

		const removed: SessionRemoveEvent = { type: "session.remove", ...sessionBase };
		// kick_me 被踢; leave 自己退出; 其余(实现差异)缺省表示未知
		const removeReason = data.sub_type === "kick_me"
			? "kick"
			: data.sub_type === "leave" ? "leave" : undefined;
		if (removeReason) removed.reason = removeReason;
		return removed;
	}

	const userPlatformId = String(rawUserId);
	const base = {
		memberId: ctx.codec.resolveUserId(userPlatformId),
		sessionType: "group" as const,
		sessionId: ctx.resolveSessionId("group", String(rawGroupId)),
		time,
		platform: PLATFORM,
		source: data
	};

	// 群通知不带昵称: 仅当昵称缓存里有见过的真实昵称时才填, 不拿平台 id 冒充
	const cachedName = ctx.identities.get(userPlatformId);

	if (data.notice_type === "group_increase") {
		const event: MemberAddEvent = { type: "member.add", ...base };
		if (cachedName) event.memberName = cachedName;
		const rawOperatorId = route.operatorId(data);
		if (rawOperatorId !== undefined && rawOperatorId !== null) {
			event.operatorId = ctx.codec.resolveUserId(String(rawOperatorId));
		}
		return event;
	}

	const event: MemberRemoveEvent = { type: "member.remove", ...base };
	const removeReason = route.reason(data);
	if (removeReason) event.reason = removeReason;
	if (cachedName) event.memberName = cachedName;
	const rawOperatorId = route.operatorId(data);
	if (rawOperatorId !== undefined && rawOperatorId !== null) {
		event.operatorId = ctx.codec.resolveUserId(String(rawOperatorId));
	}
	return event;
}
