import type { MessageCreateEvent, MessageQuote } from "../../src/protocols/event/message";
import type { InteractionCreateEvent } from "../../src/protocols/event/interaction";
import type { MemberAddEvent, MemberRemoveEvent } from "../../src/protocols/event/member";
import type { BotEvents } from "../../src/protocols/events";
import type { MessageBlockReceive } from "../../src/protocols/message-block";
import type { SessionType } from "../../src/entity/session";
import { attachmentsToBlocks, parseContent, stripBotMention } from "./codec";
import { PLATFORM } from "./config";
import type { QQGroupMemberEventData, QQInteractionData, QQMessageData, QQUser, QQWebSocketPayload } from "./types";

/**
 * 平台事件 -> 框架事件
 *
 * 路由以表驱动: 新增一类消息事件只需要往 {@link MESSAGE_ROUTES} 加一行,
 * 不需要改动解析逻辑本身。
 *
 * 本模块是纯函数(平台标识转换通过 {@link QQEventDeps} 注入), 因此可被自检脚本直接调用。
 */

/** 事件构建所需的框架能力 */
export interface QQEventDeps {
	/** 平台用户 id -> 框架账号 uuid */
	resolveUserId: (platformId: string) => string;
	/** 平台会话 id -> 框架会话 uuid */
	resolveSessionId: (type: SessionType, platformId: string) => string;
}

/** 一类消息事件的解析规则 */
export interface QQMessageRoute {
	/** 该事件属于哪种会话 */
	sessionType: SessionType;
	/** 取平台会话 id; 取不到返回 undefined, 该事件被丢弃 */
	sessionId: (data: QQMessageData) => string | undefined;
	/** 取发送者平台 id; 取不到返回 undefined, 该事件被丢弃 */
	senderId: (data: QQMessageData) => string | undefined;
	/**
	 * 该路由收到的消息是否必然是 @ 本 Bot 的。
	 *
	 * 当平台只在"被 @"时才推送这类事件(如 `GROUP_AT_MESSAGE_CREATE`)时置 `true`;
	 * 未设置时按 `mentions[].is_you` 判定。
	 */
	atSelf?: boolean;
}

/**
 * 取用户 openid
 *
 * 平台在不同事件里用不同字段名承载同一个身份(member_openid / user_openid / id),
 * 这里统一收口, 避免每个调用点各写一遍 `||` 链。
 */
export function pickUserId(user: QQUser | undefined): string | undefined {
	if (!user) return undefined;
	return user.member_openid || user.user_openid || user.id || undefined;
}

/** 消息事件路由表: 键为网关下发的 `t` */
export const MESSAGE_ROUTES: Record<string, QQMessageRoute> = {
	// 群聊: 仅 @机器人 时下发
	GROUP_AT_MESSAGE_CREATE: {
		sessionType: "group",
		sessionId: (data) => data.group_openid,
		senderId: (data) => pickUserId(data.author),
		atSelf: true
	},
	// 群聊: 全量消息(需平台开通)
	GROUP_MESSAGE_CREATE: {
		sessionType: "group",
		sessionId: (data) => data.group_openid,
		senderId: (data) => pickUserId(data.author)
	},
	// 单聊
	C2C_MESSAGE_CREATE: {
		sessionType: "private",
		sessionId: (data) => pickUserId(data.author),
		senderId: (data) => pickUserId(data.author)
	}
};

/**
 * 把一个网关数据包解析为框架事件
 *
 * @param payload 网关下行数据包
 * @param deps 平台标识转换能力
 * @returns 事件对象; 非消息事件或缺少关键字段时为 `null`
 */
export function buildQQEvent(payload: QQWebSocketPayload, deps: QQEventDeps): BotEvents | null {
	const t = payload.t;
	if (!t) return null;

	// 互动事件(按钮点击)走独立解析分支, 结构与消息事件完全不同
	if (t === "INTERACTION_CREATE") {
		const data = payload.d as QQInteractionData | undefined;
		if (!data || typeof data !== "object") return null;
		// 信封 id: 网关最外层有就用; 没有则用 "事件名:d.id" 构造 —— 平台要求的
		// 被动回复凭证就是这种带前缀形态, 不能裸 UUID
		const envelopeId = payload.id || (data.id ? `${t}:${data.id}` : undefined);
		return buildInteractionCreate(data, deps, envelopeId);
	}

	// 群成员增减走独立解析分支: 单人单事件, 结构与消息事件无关
	if (t === "GROUP_MEMBER_ADD" || t === "GROUP_MEMBER_REMOVE") {
		const data = payload.d as QQGroupMemberEventData | undefined;
		if (!data || typeof data !== "object") return null;
		return buildMemberEvent(t, data, deps);
	}

	const route = MESSAGE_ROUTES[t];
	if (!route) return null;

	const data = payload.d as QQMessageData | undefined;
	if (!data || typeof data !== "object") return null;

	const sessionPlatformId = route.sessionId(data);
	if (!sessionPlatformId) return null;

	const senderPlatformId = route.senderId(data);
	if (!senderPlatformId) return null;

	return buildMessageCreate(data, route, sessionPlatformId, senderPlatformId, deps);
}

/**
 * 判断该消息是否 @ 了本 Bot
 *
 * 平台不提供 @ 信息时返回 `false`(而不是 `undefined`): 路由已经决定了事件的
 * 会话类型与来源, 缺少 mentions 只可能是私聊或平台裁剪, 两者都不构成 @。
 */
function isMentionedSelf(data: QQMessageData, route: QQMessageRoute): boolean {
	if (route.atSelf === true) return true;
	return (data.mentions ?? []).some((m) => m?.is_you === true);
}

/**
 * 构造 `message.create` 事件
 *
 * @param data 平台事件数据
 * @param route 命中的路由规则
 * @param sessionPlatformId 平台会话 id
 * @param senderPlatformId 发送者平台 id
 * @param deps 平台标识转换能力
 */
export function buildMessageCreate(
	data: QQMessageData,
	route: QQMessageRoute,
	sessionPlatformId: string,
	senderPlatformId: string,
	deps: QQEventDeps
): MessageCreateEvent {
	const raw = (data.content ?? "").trim();
	const text = stripBotMention(raw, data.mentions);

	// 被提及用户昵称表, 用于补全提及消息段的 name
	const names = new Map<string, string>();
	for (const user of data.mentions ?? []) {
		const platformId = pickUserId(user);
		if (platformId) names.set(platformId, user.username ?? "");
	}

	const richContent: MessageBlockReceive[] = parseContent(text, {
		resolveId: (platformId) => deps.resolveUserId(platformId),
		names
	});

	// 图片/视频/语音附件追加为对应的媒体消息段
	richContent.push(...attachmentsToBlocks(data.attachments));

	// 空消息(如纯图片且无文本)时兜底一个空文本段, 保证 blocks 非空
	if (richContent.length === 0) richContent.push({ type: "text", text });

	const event: MessageCreateEvent = {
		type: "message.create",
		messageId: data.id ?? "",
		senderId: deps.resolveUserId(senderPlatformId),
		senderName: data.author?.username ?? "",
		sessionType: route.sessionType,
		sessionId: deps.resolveSessionId(route.sessionType, sessionPlatformId),
		text,
		richContent,
		mentionedSelf: isMentionedSelf(data, route),
		quoteToken: resolveQuoteToken(data),
		time: Date.now(),
		platform: PLATFORM,
		// 被动回复需要原样回传的 msg_id
		extra: { msg_id: data.id },
		source: data
	};

	const quote = buildQuote(data, deps);
	if (quote) event.quote = quote;

	return event;
}

/**
 * 构造 `interaction.create` 事件(按钮点击)
 *
 * 仅映射 type=11(消息按钮回调); 其他互动类型(快捷菜单/消息反馈/授权等)返回
 * null, 由调用方按未建模事件转发逃生舱。必填字段缺失(无互动id/无回传值/无法
 * 定位会话或点击者)时同样返回 null, 按"残缺事件"丢弃。
 * 频道场景(guild)暂不支持: 其会话定位结构不同, 返回 null 走逃生舱。
 *
 * 注意: 群/单聊场景的 resolved 不携带所在消息id(messageId 保持不填, 表示未知)。
 * **被动回复凭证用 event_id**(官方: "被动回复的事件 ID, 从事件最外层的id获取,
 * 与 msg_id 二选一", 支持事件含 INTERACTION_CREATE): 放网关信封 id
 * (缺信封时按 `t:d.id` 构造, 见 buildQQEvent)。msg_id 是消息凭证, 填互动事件
 * 的id会被 40034024 "msg_id无效或越权" 拒绝(真机实测)。
 * 互动回执 PUT /interactions/{id} 用 d.id 裸 UUID, 由 interactionId 承载。
 */
export function buildInteractionCreate(
	data: QQInteractionData,
	deps: QQEventDeps,
	envelopeId?: string
): InteractionCreateEvent | null {
	if (data.type !== 11) return null;

	const id = data.id;
	const resolved = data.data?.resolved;
	// 无互动id或无回传值都是残缺事件: 没有回传值插件无从路由, 不能派发
	if (!id || !resolved?.button_data) return null;

	const scene = data.scene;
	if (scene !== "group" && scene !== "c2c") return null;

	const sessionType: SessionType = scene === "group" ? "group" : "private";
	const sessionPlatformId = scene === "group" ? data.group_openid : data.user_openid;
	const senderPlatformId = scene === "group"
		? (data.group_member_openid || data.user_openid)
		: data.user_openid;
	if (!sessionPlatformId || !senderPlatformId) return null;

	const event: InteractionCreateEvent = {
		type: "interaction.create",
		interactionId: id,
		// 按钮id缺省时退化为回传值: 插件按 data 路由依然成立
		componentId: resolved.button_id || resolved.button_data,
		data: resolved.button_data,
		senderId: deps.resolveUserId(senderPlatformId),
		sessionType,
		sessionId: deps.resolveSessionId(sessionType, sessionPlatformId),
		time: Date.now(),
		platform: PLATFORM,
		// event_id: 事件被动回复凭证(信封形态, 平台自行管理时效, 不进被动窗口);
		// interaction_id: 互动回执凭证(裸UUID), interaction.respond 动作取用
		extra: { event_id: envelopeId ?? id, interaction_id: id },
		source: data
	};
	// messageId 仅频道场景携带, 群/单聊不填(未知), 不编造
	if (resolved.message_id) event.messageId = resolved.message_id;

	return event;
}

/**
 * 构造成员增减事件(`GROUP_MEMBER_ADD` / `GROUP_MEMBER_REMOVE`)
 *
 * QQ 的群成员事件是单人单事件, 且只带脱敏 openid:
 * - 没有昵称 -> `memberName` 缺省
 * - 没有操作者字段 -> `operatorId` 缺省
 * - 不区分主动退群与被移出 -> `reason` 缺省
 *
 * 另外, QQ 开放平台没有"Bot 被拉进群/被移出群"类事件,
 * 因此本适配器不产生 `session.add` / `session.remove`。
 *
 * @param t 网关事件类型
 * @param data 平台事件数据
 * @param deps 平台标识转换能力
 * @returns 事件对象; 缺少群或成员 openid 时为 `null`(残缺事件, 按协议约定丢弃)
 */
export function buildMemberEvent(
	t: "GROUP_MEMBER_ADD" | "GROUP_MEMBER_REMOVE",
	data: QQGroupMemberEventData,
	deps: QQEventDeps
): MemberAddEvent | MemberRemoveEvent | null {
	const sessionPlatformId = data.group_openid;
	if (!sessionPlatformId) return null;

	const memberPlatformId = data.member_openid || data.user_openid;
	if (!memberPlatformId) return null;

	// 平台时间戳是 Unix 秒, 转毫秒; 取不到或非法时退化为本地接收时间
	const ts = Number(data.timestamp);
	const time = Number.isFinite(ts) && ts > 0 ? ts * 1000 : Date.now();

	const base = {
		memberId: deps.resolveUserId(memberPlatformId),
		sessionType: "group" as const,
		sessionId: deps.resolveSessionId("group", sessionPlatformId),
		time,
		platform: PLATFORM,
		source: data
	};

	if (t === "GROUP_MEMBER_ADD") {
		return { type: "member.add", ...base };
	}
	return { type: "member.remove", ...base };
}

/**
 * 从 `message_scene.ext` 中取出引用 Token(msg_idx)
 *
 * 该字段不一定存在, 且不同事件类型格式可能不同: 取不到时返回空字符串,
 * 不能因为一个可选字段就让整个事件派发失败。
 */
export function resolveQuoteToken(data: QQMessageData): string {
	const ext = data.message_scene?.ext;
	if (!Array.isArray(ext)) return "";

	for (const kv of ext) {
		if (typeof kv === "string" && kv.startsWith("msg_idx=")) {
			return kv.slice("msg_idx=".length);
		}
	}
	return "";
}

/**
 * 从 `msg_elements` 解析被引用消息
 *
 * 仅当 `message_type === 103` 且 `msg_elements` 非空时返回对象。
 */
export function buildQuote(data: QQMessageData, deps: QQEventDeps): MessageQuote | undefined {
	if (data.message_type !== 103) return undefined;

	const elements = data.msg_elements;
	if (!Array.isArray(elements) || elements.length === 0) return undefined;

	// msg_elements[0] 通常是被引用的原始消息
	const quoted = elements[0];
	if (!quoted) return undefined;

	const quotedText = (quoted.content ?? "").trim();
	// 没有作者就当是当前消息作者说的 —— 引用作者缺失时总得有个归属
	const author = quoted.author ?? data.author;
	const authorPlatformId = pickUserId(author);

	const richContent: MessageBlockReceive[] = [{ type: "text", text: quotedText }];

	// 被引用消息的图片附件(平台只为引用消息下发附件, 不含提及数组)
	for (const attachment of quoted.attachments ?? []) {
		const contentType = attachment?.content_type ?? "";
		if (!attachment?.url || !contentType.startsWith("image/")) continue;
		richContent.push({ type: "image", url: attachment.url });
	}

	return {
		text: quotedText,
		richContent,
		senderId: authorPlatformId ? deps.resolveUserId(authorPlatformId) : "",
		senderName: author?.username ?? ""
	};
}
