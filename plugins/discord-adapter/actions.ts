import type { AdapterContext } from "../../src/plugin/contexts/adapter-context";
import type { ActionResponses, BotActions } from "../../src/protocols/actions";
import type { ActionErrorCode } from "../../src/protocols/errors";
import type { SessionType } from "../../src/entity/session";
import type Logger from "../../src/utils/logger";
import { FormData as UndiciFormData } from "undici";
import { renderBlocks, type SendableBlock } from "./codec";
import { MEDIA_EXTENSIONS, MAX_MEDIA_DOWNLOAD_BYTES, PLATFORM } from "./constants";
import type { DiscordRest } from "./rest";
import { DiscordRestError } from "./rest";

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
	/** 读取发送动作的超时(ms); 每次发送时重新读取, 配置改动无需重载插件 */
	getSendTimeout: () => number;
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
					resolveUserId: (platformId) => deps.ctx.user.get(PLATFORM, platformId),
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

/** 全部动作实现 */
export const DISCORD_ACTIONS: DiscordActionHandlers = {
	"message.send": handleMessageSend,
	"message.delete": handleMessageDelete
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
	return router;
}
