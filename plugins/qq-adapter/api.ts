import type { ActionErrorCode } from "../../src/protocols/errors";
import type Logger from "../../src/utils/logger";
import type { AccessTokenManager } from "./access";
import { BASE_URL, REQUEST_TIMEOUT } from "./config";
import type { QQSendMessageResult, QQSendTarget } from "./types";

/** HTTP 状态码 -> 框架错误码(与 discord-adapter rest.ts 的 mapStatus 对齐) */
function mapStatus(status: number | undefined): ActionErrorCode {
	switch (status) {
		case 401:
			return "PLATFORM_UNAUTHENTICATED";
		case 403:
			return "PLATFORM_PERMISSION_DENIED";
		case 404:
			return "SESSION_NOT_FOUND";
		case 413:
			return "PARAMS_UNSUPPORTED";
		case 429:
			return "PLATFORM_REACH_LIMIT";
		default:
			// 5xx 是平台故障; 已收录状态外的 HTTP 响应无法归类, 落 UNKNOWN_ERROR
			if (status !== undefined && status >= 500) return "PLATFORM_ERROR";
			// 没有 HTTP 响应说明请求根本没发出去, 是网络层的问题
			return status === undefined ? "REQUEST_ERROR" : "UNKNOWN_ERROR";
	}
}

/**
 * QQ 平台业务错误码 -> 框架错误码
 *
 * 来源: QQ 开放平台 v2 接口文档的错误码表(发送群聊/单聊消息、撤回等接口页),
 * 以及社区实测手册(撤回 2 分钟时间窗 40064004)。只收录能明确归类的,
 * 未收录的错误码回落到 {@link mapStatus}, 不硬猜。
 */
const PLATFORM_CODE_MAP: Record<number, ActionErrorCode> = {
	// 被动凭证/时间窗失效(msg_id, event_id, 撤回窗口)
	304103: "SESSION_EXPIRED",     // 消息ID已过期, 不能回复
	40034005: "SESSION_EXPIRED",   // 回复消息msg_id已过期
	40034024: "SESSION_EXPIRED",   // 请求参数msg_id无效或越权
	40034025: "SESSION_EXPIRED",   // 请求参数event_id无效
	40034026: "SESSION_EXPIRED",   // 请求参数event_id已过期
	40034128: "SESSION_EXPIRED",   // 被动回复时间或次数超限
	40064004: "SESSION_EXPIRED",   // 撤回超出时间窗口(实测约2分钟)

	// 频控/额度
	22009: "PLATFORM_REACH_LIMIT",   // 消息发送超频
	40034100: "PLATFORM_REACH_LIMIT", // 主动消息发送超过频控限制
	40034122: "PLATFORM_REACH_LIMIT", // 召回消息已达区间上限

	// 权限
	304004: "PLATFORM_PERMISSION_DENIED",  // 无权限使用ARK模板
	304036: "PLATFORM_PERMISSION_DENIED",  // 无Markdown模板权限
	304064: "PLATFORM_PERMISSION_DENIED",  // 订阅消息未授权
	40034027: "PLATFORM_PERMISSION_DENIED", // 该事件不支持回复消息
	40034101: "PLATFORM_PERMISSION_DENIED", // 机器人非群成员
	40034105: "PLATFORM_PERMISSION_DENIED", // 主动消息发送失败, 无权限
	40034127: "PLATFORM_PERMISSION_DENIED", // 无markdown模板权限
	40054002: "PLATFORM_PERMISSION_DENIED", // 机器人被禁言
	40054003: "PLATFORM_PERMISSION_DENIED", // 机器人不是群成员
	40054004: "PLATFORM_PERMISSION_DENIED", // 无好友关系
	40054013: "PLATFORM_PERMISSION_DENIED", // 用户拒收消息

	// 参数/内容不被平台接受
	22006: "PARAMS_UNSUPPORTED",  // 消息类型与内容不匹配
	304061: "PARAMS_UNSUPPORTED", // 消息内容无效
	304062: "PARAMS_UNSUPPORTED", // 订阅按钮数量达到上限
	304080: "PARAMS_UNSUPPORTED", // 文件信息无效
	340069: "PARAMS_UNSUPPORTED", // 消息类型无效
	40034006: "PARAMS_UNSUPPORTED", // 消息内容违规
	40034008: "PARAMS_UNSUPPORTED", // markdown参数有空值
	40034009: "PARAMS_UNSUPPORTED", // markdown参数有换行符
	40034010: "PARAMS_UNSUPPORTED", // 模版参数中不能含有markdown语法
	40034011: "PARAMS_UNSUPPORTED", // 无效的markdown内容
	40034029: "PARAMS_UNSUPPORTED", // 内联键盘行/列超限
	40034106: "PARAMS_UNSUPPORTED", // 消息不支持该指令类型
	40034108: "PARAMS_UNSUPPORTED", // 指令参数长度超限
	40034109: "PARAMS_UNSUPPORTED", // 指令参数解析失败
	40034124: "PARAMS_UNSUPPORTED", // markdown消息参数错误
	40054005: "PARAMS_UNSUPPORTED", // 消息被去重(msg_id+msg_seq重复)
	40054007: "PARAMS_UNSUPPORTED", // 消息长度超限
	40054010: "PARAMS_UNSUPPORTED", // 不允许发送URL
	40054018: "PARAMS_UNSUPPORTED", // 消息过长或异常

	// 平台侧故障(可重试)
	304082: "PLATFORM_ERROR",  // 富媒体资源拉取失败
	304083: "PLATFORM_ERROR",  // 富媒体资源转换失败
	340067: "PLATFORM_ERROR",  // 获取机器人信息失败
	40034004: "PLATFORM_ERROR", // 富媒体信息转存失败
	40054006: "PLATFORM_ERROR", // 验证好友关系失败
	50055001: "PLATFORM_ERROR", // 消息发送异常
	50055002: "PLATFORM_ERROR", // 消息发送异常
	50055006: "PLATFORM_ERROR", // ARK消息发送异常
	40054016: "PLATFORM_UNAUTHENTICATED", // 机器人已下线(账号会话不可用)
};

/** 从错误响应体中提取平台业务错误码; 非 JSON 或无 code 字段时为 undefined */
function parsePlatformCode(text: string): number | undefined {
	try {
		const parsed = JSON.parse(text) as { code?: unknown };
		return typeof parsed?.code === "number" ? parsed.code : undefined;
	} catch {
		return undefined;
	}
}

/** 区分超时与一般网络错误(AbortSignal.timeout 的中止原因名为 TimeoutError) */
function isTimeout(e: unknown): boolean {
	return e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
}

/** QQ API 调用失败, 携带框架错误码供动作层直接转成失败响应 */
export class QQApiError extends Error {
	/** 框架错误码 */
	readonly code: ActionErrorCode;

	constructor(
		message: string,
		/** HTTP 状态码, 网络层失败时为 undefined */
		readonly status?: number,
		/** 平台业务错误码(错误响应体 JSON 的 code 字段), 响应体非 JSON 或网络层失败时为 undefined */
		readonly platformCode?: number,
		/** 显式指定框架错误码, 优先于映射表(用于无 HTTP 响应但已知原因的场景) */
		code?: ActionErrorCode
	) {
		super(message);
		this.name = "QQApiError";
		// 显式指定 > 平台业务码映射 > HTTP 状态码映射
		this.code = code
			?? (platformCode !== undefined ? PLATFORM_CODE_MAP[platformCode] : undefined)
			?? mapStatus(status);
	}
}

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

/**
 * QQ 开放平台 HTTP 接口封装
 *
 * 只负责"发请求 / 解析响应 / 在失败时抛出 {@link QQApiError}"。
 * 把失败统一转成异常, 是为了让上层(动作处理器)用一个 try/catch 收口,
 * 不必在每个调用点判空返回值。
 *
 * 新增接口的姿势: 优先用 {@link request} 直接调用, 只有当某接口需要
 * 额外校验(如"响应必须带 id")时才像 {@link sendMessage} 那样包一层。
 */
export class QQApi {
	constructor(
		private access: AccessTokenManager,
		private logger: Logger
	) { }

	/** 取 token, 取不到直接失败 —— 后续请求没有意义 */
	private async requireToken(): Promise<string> {
		const token = await this.access.get();
		if (!token) throw new QQApiError("无可用 AccessToken", undefined, undefined, "PLATFORM_UNAUTHENTICATED");
		return token;
	}

	/**
	 * 发送消息
	 *
	 * `msg_type=2` 走文本(markdown), `msg_type=7` 走富媒体, 由调用方在 body 中给定。
	 * @returns 消息 id 与可选的引用 token
	 */
	async sendMessage(
		target: QQSendTarget,
		body: Record<string, unknown>
	): Promise<{ id: string; token?: string }> {
		const data = await this.request<QQSendMessageResult>(
			"POST",
			`${this.scenePath(target)}/messages`,
			body
		);

		// 发送成功但缺 id 不能算成功: 后续撤回/回复都依赖这个 id
		if (!data?.id) {
			throw new QQApiError(`响应缺少消息 id: ${JSON.stringify(data)}`, undefined, undefined, "PLATFORM_RESPONSE_ERROR");
		}

		const token = data.ext_info?.ref_idx;
		return token ? { id: String(data.id), token } : { id: String(data.id) };
	}

	/** 撤回消息 */
	async deleteMessage(target: QQSendTarget, messageId: string): Promise<void> {
		await this.request("DELETE", `${this.scenePath(target)}/messages/${messageId}`);
	}

	/**
	 * 响应互动事件
	 *
	 * `PUT /interactions/{id}` 不在 `/v2/` 前缀下, 因此不走 {@link request}。
	 * 仅接受状态码(code 0=成功, 1=失败等), 不接受文案; 同一互动id只能回应一次,
	 * 重复回应由调用方去重。
	 */
	async respondInteraction(interactionId: string, code: number): Promise<void> {
		const token = await this.requireToken();

		let response: Response;
		try {
			response = await fetch(`${BASE_URL}/interactions/${encodeURIComponent(interactionId)}`, {
				method: "PUT",
				headers: { Authorization: `QQBot ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ code }),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT)
			});
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			throw new QQApiError(
				isTimeout(e) ? `请求 PUT interactions 超时` : `请求 PUT interactions 失败: ${msg}`,
				undefined,
				undefined,
				isTimeout(e) ? "REQUEST_TIMEOUT" : "REQUEST_ERROR"
			);
		}

		if (!response.ok) {
			const detail = await response.text().catch(() => "") || response.statusText;
			this.logger.error(`API 失败 [PUT interactions]: ${response.status} ${detail}`);
			throw new QQApiError(`QQ API 错误 (${response.status}): ${detail}`, response.status, parsePlatformCode(detail));
		}
	}

	/**
	 * 发起一次 API 请求
	 *
	 * @param method HTTP 方法
	 * @param path 相对 `/v2/` 的路径, 如 `groups/xxx/messages`
	 * @param body 请求体, 为 `undefined` 时不发送 body 也不带 Content-Type
	 * @param timeout 超时(ms)
	 * @returns 解析后的响应体; 响应为空或非 JSON 时返回 `null`
	 */
	async request<T = any>(
		method: HttpMethod,
		path: string,
		body?: unknown,
		timeout: number = REQUEST_TIMEOUT
	): Promise<T> {
		const token = await this.requireToken();
		const headers: Record<string, string> = { Authorization: `QQBot ${token}` };
		if (body !== undefined) headers["Content-Type"] = "application/json";

		let response: Response;
		try {
			// body 为 undefined 时必须整个不写该属性: exactOptionalPropertyTypes 下
			// `body: undefined` 不是合法的 RequestInit
			const init: RequestInit = {
				method,
				headers,
				signal: AbortSignal.timeout(timeout)
			};
			if (body !== undefined) init.body = JSON.stringify(body);

			response = await fetch(`${BASE_URL}/v2/${path}`, init);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			throw new QQApiError(
				isTimeout(e) ? `请求 ${method} ${path} 超时` : `请求 ${method} ${path} 失败: ${msg}`,
				undefined,
				undefined,
				isTimeout(e) ? "REQUEST_TIMEOUT" : "REQUEST_ERROR"
			);
		}

		// 先取文本: 失败响应体不一定是 JSON, 直接 resp.json() 会再抛一个无关异常
		const text = await response.text().catch(() => "");

		if (!response.ok) {
			const detail = text || response.statusText;
			this.logger.error(`API 失败 [${method} ${path}]: ${response.status} ${detail}`);
			throw new QQApiError(`QQ API 错误 (${response.status}): ${detail}`, response.status, parsePlatformCode(text));
		}

		// DELETE 与 upload_part_finish 可能返回空体
		if (!text) return null as T;

		try {
			return JSON.parse(text) as T;
		} catch {
			// 少数接口返回非 JSON(如纯文本), 交由调用方决定如何处理
			return text as unknown as T;
		}
	}

	/** 群聊/单聊在接口路径上的分段名 */
	private scenePath(target: QQSendTarget): string {
		return target.type === "group" ? `groups/${target.id}` : `users/${target.id}`;
	}
}
