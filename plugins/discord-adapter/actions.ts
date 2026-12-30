import type { AdapterContext } from "../../src/plugin/contexts/adapter-context";
import type { ActionResponses, BotActions } from "../../src/protocols/actions";
import type { Member } from "../../src/protocols/action/member-list";
import type { ButtonRow } from "../../src/protocols/button";
import type { ActionErrorCode } from "../../src/protocols/errors";
import type { SessionType } from "../../src/entity/session";
import type Logger from "../../src/utils/logger";
import { FormData as UndiciFormData } from "undici";
import { renderBlocks, type SendableBlock } from "./codec";
import { ChannelCache } from "./cache";
import { MEDIA_EXTENSIONS, MAX_MEDIA_DOWNLOAD_BYTES, PLATFORM } from "./constants";
import type { DiscordRest } from "./rest";
import { DiscordRestError } from "./rest";

/**
 * 互动ACK去重
 *
 * Discord 要求互动必须在 3 秒内回应, 显式 respond 与兜底 ACK(见适配器 index
 * 的兜底定时器)会竞争同一个互动, 这里统一收口。条目带时间戳惰性过期, 覆盖到
 * 分钟级以吸收迟到的重复 respond。
 */
export class InteractionAckManager {
	/** 互动id -> 标记时间(ms) */
	private claimed = new Map<string, number>();
	/** 标记保留时长: 过这个时间的标记视为可回收(互动凭证本身 15 分钟失效) */
	private static TTL = 60_000;

	has(id: string): boolean {
		const at = this.claimed.get(id);
		if (at === undefined) return false;
		if (Date.now() - at > InteractionAckManager.TTL) {
			this.claimed.delete(id);
			return false;
		}
		return true;
	}

	/** 标记为已回应; 已存在时返回 false */
	claim(id: string): boolean {
		if (this.has(id)) return false;
		this.claimed.set(id, Date.now());
		return true;
	}

	/** 释放标记, 允许后续重试(如网络失败后兜底定时器接管) */
	release(id: string): void {
		this.claimed.delete(id);
	}

	destroy(): void {
		this.claimed.clear();
	}
}

/**
 * Bot 动作 -> Discord REST API
 *
 * 动作类型到处理器的映射集中在一处, 由 {@link DiscordActionHandlers} 用映射类型
 * 强制穷尽: 框架新增 Action 类型时这里会因"少一个键"而编译失败,
 * 不会出现动作无人处理、调用方只拿到 ADAPTER_UNHANDLED 的情况。
 */

/** 动作处理器依赖 */
export interface DiscordActionDeps {
	ctx: AdapterContext;
	rest: DiscordRest;
	logger: Logger;
	/** 频道/服务器信息缓存: guild 反查优先走缓存, 未命中再回源 REST */
	cache: ChannelCache;
	/** 读取发送动作的超时(ms); 每次发送时重新读取, 配置改动无需重载插件 */
	getSendTimeout: () => number;
	/** 互动ACK去重: 显式 respond 与兜底 ACK 的竞争收口 */
	ack: InteractionAckManager;
}

/** 源事件的 extra */
export type ActionExtra = Record<string, any> | undefined;

/** 单个动作类型的处理器签名 */
export type DiscordActionHandler<K extends BotActions["type"]> = (
	action: Extract<BotActions, { type: K }>,
	extra: ActionExtra,
	deps: DiscordActionDeps
) => Promise<ActionResponses[K]>;

/** 全部动作的实现表(键必须覆盖 BotActions 的所有 type) */
export type DiscordActionHandlers = {
	[K in BotActions["type"]]: DiscordActionHandler<K>;
};

/** 发送目标: 已解析并校验过的频道 */
interface SendTarget {
	type: "channel" | "private";
	/** 频道平台 id(snowflake) */
	id: string;
}

type TargetResult =
	| { ok: true; target: SendTarget }
	| { ok: false; error: string; code: ActionErrorCode };

/** 取错误文本 */
function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/** 收窄可发送的会话类型(Discord 只有频道文本与私信) */
function isSendableSessionType(type: SessionType): type is "channel" | "private" {
	return type === "channel" || type === "private";
}

/** Discord 按钮样式码: 1 Primary / 2 Secondary / 3 Success / 4 Danger / 5 Link */
const BUTTON_STYLE = { primary: 1, secondary: 2, success: 3, danger: 4, link: 5 } as const;

/** 组件行数与每行组件数上限(Discord: 5×5) */
const BUTTON_ROWS_LIMIT = 5;
const BUTTONS_PER_ROW_LIMIT = 5;

/**
 * 把框架按钮行映射为 Discord components(ActionRow[])
 *
 * URL 按钮为 Link 样式(style 5, 必须带 url 且不产生交互回调), 回传值按钮的
 * custom_id 即路由键。按钮 extra 逃生舱并入组件对象(如 disabled/emoji)。
 *
 * @returns components 字段; 无有效按钮时为 undefined
 */
export function renderComponents(rows: ButtonRow[] | undefined): Record<string, unknown>[] | undefined {
	if (!rows?.length) return undefined;

	const components = rows.slice(0, BUTTON_ROWS_LIMIT).map((row) => ({
		type: 1,
		components: row.buttons.slice(0, BUTTONS_PER_ROW_LIMIT).map((button): Record<string, unknown> | null => {
			const extra = (button.extra ?? {}) as Record<string, unknown>;

			// URL 按钮: Link 样式, 跳转不回调
			if (button.url) {
				return { ...extra, type: 2, style: BUTTON_STYLE.link, label: button.label, url: button.url };
			}
			// 无行为按钮丢弃
			if (!button.data) return null;

			return {
				...extra,
				type: 2,
				style: BUTTON_STYLE[button.style ?? "secondary"],
				label: button.label,
				custom_id: button.data
			};
		}).filter(Boolean)
	})).filter((row) => row.components.length > 0);

	return components.length ? components : undefined;
}

/**
 * 把框架会话 uuid 解析为发送目标
 *
 * 平台不匹配、会话类型不支持都返回失败而不是静默忽略: 动作已被框架路由到本适配器,
 * "不归我管" 不是合法状态, 静默会让问题伪装成 ADAPTER_UNHANDLED。
 */
function resolveTarget(ctx: AdapterContext, session: string): TargetResult {
	const info = ctx.session.query(session);

	if (!info) {
		return { ok: false, error: `Session not found: ${session}`, code: "PARAMS_INVALID" };
	}

	if (info.platform !== PLATFORM) {
		return {
			ok: false,
			error: `Platform mismatch: expected ${PLATFORM}, got ${info.platform}`,
			code: "UNKNOWN_PLATFORM"
		};
	}

	if (!isSendableSessionType(info.type)) {
		return {
			ok: false,
			error: `Unsupported session type: ${info.type}`,
			code: "PARAMS_INVALID" // 通常框架的session管理器不会搞混, 只能是调用方瞎传
		};
	}

	return { ok: true, target: { type: info.type, id: info.id } };
}

/** message.send */
const handleMessageSend: DiscordActionHandler<"message.send"> = async (action, _extra, deps) => {
	const resolved = resolveTarget(deps.ctx, action.session);
	if (!resolved.ok) {
		deps.logger.error(`发送消息失败: ${resolved.error}`);
		return { success: false, error: resolved.error, code: resolved.code };
	}

	const { target } = resolved;
	const path = `/channels/${target.id}/messages`;

	// 引用: Discord 用 message_reference 承载, 引用的是平台消息 id(quoteToken)
	const messageReference = action.quote
		? { message_id: action.quote }
		: undefined;

	try {
		let content = "";
		let files: { filename: string; data: Buffer }[] = [];

		if (typeof action.message === "string") {
			content = action.message;
		} else {
			const rendered = renderBlocks(
				action.message as SendableBlock[],
				{
					// 发送侧只消费 resolvePlatformId; resolveUserId 仅为满足完整签名
					resolveUserId: (platformId) => deps.ctx.user.resolve(PLATFORM, platformId),
					resolvePlatformId: (userId) => {
						const info = deps.ctx.user.query(userId);
						return info?.platform === PLATFORM ? info.id : null;
					}
				},
				(type) => MEDIA_EXTENSIONS[type] ?? "bin"
			);

			content = rendered.content;

			// URL 媒体: Discord 不能直接引用外部地址, 下载后以附件形式上传;
			// 下载失败的退化为正文 URL(Discord 会渲染成预览卡片)
			for (const url of rendered.pendingUrls) {
				try {
					const data = await deps.rest.download(url, MAX_MEDIA_DOWNLOAD_BYTES);
					files.push({ filename: `media.${extensionOf(url)}`, data });
				} catch (e) {
					deps.logger.warn(`媒体下载失败, 降级为正文链接: ${errorMessage(e)}`);
					content += (content ? "\n" : "") + url;
				}
			}
			files.push(...rendered.files);
		}

		// 空消息不要白发: 全部块都无法渲染且没有任何附件
		if (!content.trim() && files.length === 0) {
			return { success: false, code: "PARAMS_UNSUPPORTED", error: "Empty message body" };
		}

		const payload: Record<string, unknown> = { content };
		if (messageReference) payload.message_reference = messageReference;

		// 按钮挂载: bot token 发送可直接带 components(无需 webhook 的 with_components)
		const components = renderComponents(action.buttons);
		if (components) payload.components = components;

		let res: { id?: string };

		if (files.length > 0) {
			// multipart: JSON 载荷放进 payload_json 字段, 文件按 files[0..N] 编号。
			// 必须用 undici 的 FormData: Node 全局 FormData 与 npm undici 不是同一个类,
			// 跨 realm 的品牌检查会让 undici fetch 把它当普通对象序列化成 text/plain,
			// Discord 会报 50035 CONTENT_TYPE_INVALID
			const form = new UndiciFormData();
			form.append("payload_json", JSON.stringify(payload));
			for (let i = 0; i < files.length; i++) {
				const file = files[i];
				if (!file) continue;
				form.append(`files[${i}]`, new Blob([new Uint8Array(file.data)]), file.filename);
			}
			res = await deps.rest.request<{ id?: string }>("POST", path, { form, timeoutMs: deps.getSendTimeout() });
		} else {
			res = await deps.rest.request<{ id?: string }>("POST", path, { json: payload, timeoutMs: deps.getSendTimeout() });
		}

		if (!res?.id) {
			return {
				success: false,
				code: "PLATFORM_RESPONSE_ERROR",
				error: `Discord API 响应缺少消息 id: ${JSON.stringify(res)}`
			};
		}

		return { success: true, id: res.id };
	} catch (e) {
		const msg = errorMessage(e);

		// 请求超时: 结果未知, 不建议调用方盲目重试(可能重复发送)
		if (e instanceof DiscordRestError && e.code === "REQUEST_TIMEOUT") {
			deps.logger.warn(`发送消息超时(请求已发出, 结果未知): ${msg}`);
			return {
				success: false,
				code: "REQUEST_TIMEOUT",
				error: `请求已发出但未在限定时间内收到响应, 结果未知, 请勿直接重发 (${msg})`
			};
		}

		const code: ActionErrorCode = e instanceof DiscordRestError ? e.code : "PLATFORM_ERROR";
		deps.logger.error(`发送消息失败: ${msg}`);
		return { success: false, code, error: msg };
	}
};

/** message.delete */
const handleMessageDelete: DiscordActionHandler<"message.delete"> = async (action, _extra, deps) => {
	const resolved = resolveTarget(deps.ctx, action.session);
	if (!resolved.ok) {
		deps.logger.error(`撤回消息失败: ${resolved.error}`);
		return { success: false, error: resolved.error, code: resolved.code };
	}

	try {
		await deps.rest.request<undefined>(
			"DELETE",
			`/channels/${resolved.target.id}/messages/${action.id}`,
			{ timeoutMs: deps.getSendTimeout() }
		);
		return { success: true };
	} catch (e) {
		const msg = errorMessage(e);
		const code: ActionErrorCode = e instanceof DiscordRestError ? e.code : "PLATFORM_ERROR";
		deps.logger.error(`撤回消息失败: ${msg}`);
		return { success: false, code, error: msg };
	}
};

/**
 * message.update
 *
 * 整体替换消息正文; buttons 不传时整个不带 components 字段(平台语义为保持
 * 原按钮不变)。更新不支持重传附件: 媒体块降级为正文链接(与发送的下载失败
 * 降级一致)。
 */
const handleMessageUpdate: DiscordActionHandler<"message.update"> = async (action, _extra, deps) => {
	const resolved = resolveTarget(deps.ctx, action.session);
	if (!resolved.ok) {
		deps.logger.error(`更新消息失败: ${resolved.error}`);
		return { success: false, error: resolved.error, code: resolved.code };
	}

	const components = renderComponents(action.buttons);

	let content = "";
	if (typeof action.message === "string") {
		content = action.message;
	} else {
		const rendered = renderBlocks(
			action.message as SendableBlock[],
			{
				resolveUserId: (platformId) => deps.ctx.user.resolve(PLATFORM, platformId),
				resolvePlatformId: (userId) => {
					const info = deps.ctx.user.query(userId);
					return info?.platform === PLATFORM ? info.id : null;
				}
			},
			(type) => MEDIA_EXTENSIONS[type] ?? "bin"
		);
		content = rendered.content;
		// 更新不重传附件: URL 媒体降级为正文链接
		for (const url of rendered.pendingUrls) {
			content += (content ? "\n" : "") + url;
		}
	}

	if (!content.trim() && !components) {
		return { success: false, code: "PARAMS_INVALID", error: "Empty update" };
	}

	const payload: Record<string, unknown> = { content };
	if (components) payload.components = components;

	try {
		await deps.rest.request(
			"PATCH",
			`/channels/${resolved.target.id}/messages/${action.id}`,
			{ json: payload, timeoutMs: deps.getSendTimeout() }
		);
		return { success: true };
	} catch (e) {
		const msg = errorMessage(e);
		const code: ActionErrorCode = e instanceof DiscordRestError ? e.code : "PLATFORM_ERROR";
		deps.logger.error(`更新消息失败: ${msg}`);
		return { success: false, code, error: msg };
	}
};

/**
 * interaction.respond
 *
 * ACK 一条互动(按钮点击)。带文案时回可见消息(callback type 4), 仅状态时静默
 * ACK(type 6 DEFERRED_UPDATE_MESSAGE, 用户端无任何可见反馈); failure 且无文案
 * 时回一条"操作失败"。互动凭证 token 来自源事件的 extra(interaction_token)。
 */
const handleInteractionRespond: DiscordActionHandler<"interaction.respond"> = async (action, extra, deps) => {
	const token = typeof extra?.interaction_token === "string" ? extra.interaction_token : "";
	if (!token) {
		return { success: false, error: "缺少互动凭证(interaction_token), 无法回应互动", code: "PARAMS_INVALID" };
	}

	if (!deps.ack.claim(action.id)) return { success: true };

	const body = action.text
		? { type: 4, data: { content: action.text } }
		: action.status === "failure"
			? { type: 4, data: { content: "操作失败" } }
			: { type: 6 };

	try {
		await deps.rest.request(
			"POST",
			`/interactions/${action.id}/${token}/callback`,
			{ json: body, timeoutMs: deps.getSendTimeout() }
		);
		return { success: true };
	} catch (e) {
		// 回应失败: 释放标记, 让兜底定时器或后续重试接管
		deps.ack.release(action.id);
		const msg = errorMessage(e);
		const code: ActionErrorCode = e instanceof DiscordRestError ? e.code : "PLATFORM_ERROR";
		deps.logger.error(`响应互动失败: ${msg}`);
		return { success: false, code, error: msg };
	}
};

/**
 * 把已解析的频道级/服务器级会话 id 解析为 guild id
 *
 * 成员归属单位是服务器, 但调用方拿到的会话可能是成员通知那种 guild 级
 * 会话(id 即 guild id), 也可能是频道级消息会话(id 为频道id)。缓存命中
 * 直接用; 未命中(线程、登录后新建的频道)回源 GET /channels/{id} 反查。
 *
 * @returns guild id; 无法确定(DM频道/响应异常)时为 null
 */
async function resolveGuildId(deps: DiscordActionDeps, platformId: string): Promise<string | null> {
	const cached = deps.cache.guildIdOf(platformId);
	if (cached) return cached;

	try {
		const channel = await deps.rest.request<{ type?: number; guild_id?: string }>(
			"GET",
			`/channels/${platformId}`,
			{ timeoutMs: deps.getSendTimeout() }
		);
		const guildId = typeof channel?.guild_id === "string" && channel.guild_id ? channel.guild_id : null;
		if (guildId) deps.cache.rememberGuildId(guildId);
		return guildId;
	} catch (e) {
		deps.logger.warn(`反查频道所属服务器失败: ${errorMessage(e)}`);
		return null;
	}
}

/**
 * member.list
 *
 * REST `GET /guilds/{id}/members` 分页取成员: `limit` 钳制到平台单页上限
 * 1000, `cursor` 映射为 `after` 参数(游标即上一页最后一名成员的平台id,
 * 对调用方不透明)。剩余人数恰好整页时会多一次空页调用才终止, 无害。
 *
 * 该接口要求 GUILD_MEMBERS 特权 intent —— 与成员事件(member.add/remove)
 * 同源: 门户没开时平台回 403, 映射为 PLATFORM_PERMISSION_DENIED。
 * 私聊会话没有成员列表概念, 按"调用方类别错误"返回 PARAMS_INVALID。
 */
const handleMemberList: DiscordActionHandler<"member.list"> = async (action, _extra, deps) => {
	const resolved = resolveTarget(deps.ctx, action.session);
	if (!resolved.ok) {
		deps.logger.error(`获取成员列表失败: ${resolved.error}`);
		return { success: false, error: resolved.error, code: resolved.code };
	}

	if (resolved.target.type !== "channel") {
		return {
			success: false,
			error: "私聊会话没有成员列表, 仅服务器会话支持 member.list",
			code: "PARAMS_INVALID"
		};
	}

	const guildId = await resolveGuildId(deps, resolved.target.id);
	if (!guildId) {
		return {
			success: false,
			code: "PLATFORM_RESPONSE_ERROR",
			error: `无法确定会话所属服务器: ${resolved.target.id}`
		};
	}

	// limit 是提示: 非法值回落默认, 合法值钳到平台单页上限
	const MEMBER_PAGE_MAX = 1000;
	const requested = Number(action.limit);
	const limit = Number.isFinite(requested) && requested >= 1
		? Math.min(Math.floor(requested), MEMBER_PAGE_MAX)
		: MEMBER_PAGE_MAX;

	const params = new URLSearchParams({ limit: String(limit) });
	if (action.cursor) params.set("after", action.cursor);

	try {
		const list = await deps.rest.request<Array<{ user?: { id?: string; global_name?: string | null; username?: string }; nick?: string | null }>>(
			"GET",
			`/guilds/${guildId}/members?${params.toString()}`,
			{ timeoutMs: deps.getSendTimeout() }
		);

		if (!Array.isArray(list)) {
			const detail = JSON.stringify(list);
			deps.logger.error(`成员列表响应不是数组: ${detail}`);
			return {
				success: false,
				code: "PLATFORM_RESPONSE_ERROR",
				error: `Discord API 响应不是成员数组: ${detail}`
			};
		}

		const members: Member[] = [];
		let lastId: string | null = null;

		for (const raw of list) {
			const user = raw?.user;
			// 身份是成员条目的底线: 没有 user.id 的条目无法被框架定位, 丢弃
			const platformId = typeof user?.id === "string" && user.id ? user.id : "";
			if (!user || !platformId) continue;

			// 展示名: 服务器昵称优先(与消息事件的展示约定一致), 其次全局显示名/用户名
			const nick = typeof raw.nick === "string" ? raw.nick.trim() : "";
			const globalName = typeof user.global_name === "string" ? user.global_name.trim() : "";
			const username = typeof user.username === "string" ? user.username.trim() : "";
			const name = nick || globalName || username;

			const member: Member = { id: deps.ctx.user.resolve(PLATFORM, platformId) };
			if (name) member.name = name;
			members.push(member);
			lastId = platformId;
		}

		const result: { success: true; members: Member[]; nextCursor?: string } = { success: true, members };
		// 返回满页视为可能还有更多; 游标取最后一名成员的平台id(Discord按id序返回)
		if (list.length >= limit && lastId) result.nextCursor = lastId;
		return result;
	} catch (e) {
		const msg = errorMessage(e);
		const code: ActionErrorCode = e instanceof DiscordRestError ? e.code : "PLATFORM_ERROR";
		deps.logger.error(`获取成员列表失败: ${msg}`);
		return { success: false, code, error: msg };
	}
};

/** 全部动作实现 */
export const DISCORD_ACTIONS: DiscordActionHandlers = {
	"message.send": handleMessageSend,
	"message.delete": handleMessageDelete,
	"message.update": handleMessageUpdate,
	"interaction.respond": handleInteractionRespond,
	"member.list": handleMemberList
};

/**
 * 动作分发器
 *
 * 契约: 一定返回响应对象。未知类型与处理器抛出的异常都在这里转成失败响应。
 */
export class ActionRouter {
	private handlers = new Map<BotActions["type"], DiscordActionHandler<BotActions["type"]>>();

	constructor(private readonly logger: Logger) { }

	/** 注册处理器; 同一类型后注册的覆盖先注册的 */
	register<K extends BotActions["type"]>(type: K, handler: DiscordActionHandler<K>): this {
		this.handlers.set(type, handler as unknown as DiscordActionHandler<BotActions["type"]>);
		return this;
	}

	/** 分发一个动作, 总是返回响应对象 */
	async dispatch<T extends BotActions>(
		action: T,
		extra: ActionExtra,
		deps: DiscordActionDeps
	): Promise<ActionResponses[T["type"]]> {
		const handler = this.handlers.get(action.type);

		if (!handler) {
			this.logger.error(`收到不支持的Action类型: ${action.type}`);
			return {
				success: false,
				error: `Unsupported action type: ${action.type}`,
				code: "ACTION_UNSUPPORTED"
			} as ActionResponses[T["type"]];
		}

		try {
			return await handler(action, extra, deps) as ActionResponses[T["type"]];
		} catch (e) {
			const msg = errorMessage(e);
			this.logger.error(`处理Action ${action.type} 时异常: ${msg}`);
			return {
				success: false,
				error: msg,
				code: "ADAPTER_ERROR"
			} as ActionResponses[T["type"]];
		}
	}
}

/** 按 URL 扩展名取上传文件名后缀, 防止全部落成 media.bin */
function extensionOf(url: string): string {
	const clean = url.split("?")[0] ?? "";
	const ext = clean.split(".").pop() ?? "";
	if (ext && ext.length <= 5 && /^[a-z0-9]+$/i.test(ext)) return ext;
	return "bin";
}

/** 注册 Discord 适配器的全部动作处理器 */
export function registerDiscordActions(router: ActionRouter): ActionRouter {
	router.register("message.send", DISCORD_ACTIONS["message.send"]);
	router.register("message.delete", DISCORD_ACTIONS["message.delete"]);
	router.register("message.update", DISCORD_ACTIONS["message.update"]);
	router.register("interaction.respond", DISCORD_ACTIONS["interaction.respond"]);
	router.register("member.list", DISCORD_ACTIONS["member.list"]);
	return router;
}
