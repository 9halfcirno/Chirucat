import type Logger from "../../src/utils/logger";
import type { ActionErrorCode } from "../../src/protocols/errors";
import { fetch as undiciFetch } from "undici";
import type { FormData as UndiciFormData } from "undici";
import {
	API_TIMEOUT,
	MAX_RATE_LIMIT_WAIT,
	RATE_LIMIT_MAX_RETRIES
} from "./constants";
import type { DiscordSettings } from "./types";
import type { ProxyPool } from "./proxy";

/**
 * Discord REST API 封装
 *
 * 只关心"怎么把请求发出去并拿到结果": 鉴权、超时、429 速率限制、
 * 状态码 -> 框架错误码的映射。请求体(JSON 或 FormData)由调用方组装。
 */

/** REST 调用失败, 携带框架错误码供动作层直接转成失败响应 */
export class DiscordRestError extends Error {
	readonly status: number;
	readonly code: ActionErrorCode;
	/** 429 时由响应体 `retry_after` 换算的等待时间(ms), 仅供重试循环消费 */
	rateLimitWait?: number;

	constructor(status: number, code: ActionErrorCode, message: string) {
		super(message);
		this.name = "DiscordRestError";
		this.status = status;
		this.code = code;
	}
}

export interface RestRequestOptions {
	/** JSON 请求体(与 form 互斥) */
	json?: Record<string, unknown>;
	/**
	 * multipart 请求体(文件上传, 与 json 互斥)
	 *
	 * 必须传入 undici 的 FormData: undici fetch 对 Node 全局 FormData 做品牌检查
	 * 会失败, 退化为 text/plain 正文
	 */
	form?: UndiciFormData;
	timeoutMs?: number;
}

export interface RestDeps {
	logger: Logger;
	/** 每次请求时读取, 使配置改动即时生效 */
	getSettings: () => DiscordSettings;
	/** 代理调度器池: proxyUrl 非空时请求走代理 */
	proxy: ProxyPool;
}

/** 状态码 -> 框架错误码 */
function mapStatus(status: number): ActionErrorCode {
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
			return "PLATFORM_ERROR";
	}
}

export class DiscordRest {
	constructor(private readonly deps: RestDeps) { }

	/**
	 * 发起一次 REST 调用并解析 JSON 响应
	 *
	 * 429 会按响应里的 `retry_after` 等待后重试(至多 {@link RATE_LIMIT_MAX_RETRIES} 次),
	 * 超过等待上限或重试次数即失败。
	 */
	async request<T>(method: string, path: string, options: RestRequestOptions = {}): Promise<T> {
		const settings = this.deps.getSettings();

		if (!settings.token) {
			throw new DiscordRestError(0, "PLATFORM_UNAUTHENTICATED", "未配置 Bot Token");
		}

		const base = settings.apiBase.replace(/\/+$/, "");
		const url = `${base}${path}`;
		const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : API_TIMEOUT;

		let lastError: DiscordRestError | null = null;

		for (let attempt = 0; attempt <= RATE_LIMIT_MAX_RETRIES; attempt++) {
			if (attempt > 0 && lastError) {
				const wait = Math.min(lastError.rateLimitWait ?? 1000, MAX_RATE_LIMIT_WAIT);
				this.deps.logger.warn(`触发速率限制, ${wait}ms 后重试(${attempt}/${RATE_LIMIT_MAX_RETRIES}): ${method} ${path}`);
				await sleep(wait);
			}

			try {
				return await this.requestOnce<T>(method, url, options, timeoutMs, settings);
			} catch (e) {
				if (!(e instanceof DiscordRestError)) throw e;
				// 只有 429 才重试, 其余状态码直接失败
				if (e.status !== 429) throw e;
				lastError = e;
			}
		}

		throw lastError ?? new DiscordRestError(429, "PLATFORM_REACH_LIMIT", `速率限制重试耗尽: ${method} ${path}`);
	}

	/** 单次请求: 组装鉴权/请求体, 处理超时与状态码 */
	private async requestOnce<T>(
		method: string,
		url: string,
		options: RestRequestOptions,
		timeoutMs: number,
		settings: DiscordSettings
	): Promise<T> {
		const headers: Record<string, string> = {
			Authorization: `Bot ${settings.token}`,
			"User-Agent": "Chirucat (https://github.com/9halfcirno, 0.5.0)"
		};

		if (options.json) headers["Content-Type"] = "application/json";

		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);

		// body 条件构造: exactOptionalPropertyTypes 下不能显式传 undefined;
		// undici 的 RequestInit 与全局类型不互通, 这里以宽松形态组装再收窄
		const init: Record<string, unknown> = { method, headers, signal: controller.signal };
		if (options.form) init.body = options.form;
		else if (options.json) init.body = JSON.stringify(options.json);

		// 配置了代理则走 ProxyAgent(CONNECT 隧道), 否则直连
		const dispatcher = this.deps.proxy.get(settings.proxyUrl);
		if (dispatcher) init.dispatcher = dispatcher;

		try {
			const res = await undiciFetch(url, init as Parameters<typeof undiciFetch>[1]);

			const text = await res.text();

			// 429 的响应体带 retry_after(秒), 记在错误上供重试等待
			if (res.status === 429) {
				let wait = 1000;
				try {
					const body = JSON.parse(text) as { retry_after?: number };
					if (typeof body.retry_after === "number") wait = Math.ceil(body.retry_after * 1000);
				} catch {
					// 响应体不是 JSON: 保持默认等待
				}
				const error = new DiscordRestError(429, "PLATFORM_REACH_LIMIT", `Discord 速率限制: ${method} ${url}`);
				error.rateLimitWait = wait;
				throw error;
			}

			if (!res.ok) {
				throw new DiscordRestError(
					res.status,
					mapStatus(res.status),
					`Discord API ${res.status}: ${text.slice(0, 300) || res.statusText}`
				);
			}

			if (!text) return undefined as T;
			return JSON.parse(text) as T;
		} catch (e) {
			if (e instanceof DiscordRestError) throw e;

			// 超时(abort)与网络错误
			const isAbort = e instanceof Error && e.name === "AbortError";
			const message = isAbort ? `请求超时(${timeoutMs}ms): ${method} ${url}` : errorMessage(e);

			// 请求可能已发出但结果未知(尤其上传), 不承诺"一定没发出去"
			const error = new DiscordRestError(0, isAbort ? "REQUEST_TIMEOUT" : "REQUEST_ERROR", message);
			throw error;
		} finally {
			clearTimeout(timer);
		}
	}

	/** 下载媒体文件(URL 块 -> Buffer), 超大文件由调用方决定是否降级; 同样走代理 */
	async download(url: string, maxBytes: number): Promise<Buffer> {
		const settings = this.deps.getSettings();
		const dispatcher = this.deps.proxy.get(settings.proxyUrl);

		const init: Record<string, unknown> = {
			headers: { "User-Agent": "Chirucat (https://github.com/9halfcirno, 0.5.0)" },
			signal: AbortSignal.timeout(API_TIMEOUT)
		};
		if (dispatcher) init.dispatcher = dispatcher;

		const res = await undiciFetch(url, init as Parameters<typeof undiciFetch>[1]);

		if (!res.ok) {
			throw new DiscordRestError(res.status, "REQUEST_ERROR", `媒体下载失败(${res.status}): ${url}`);
		}

		const declared = Number(res.headers.get("content-length") ?? 0);
		if (declared > maxBytes) {
			throw new DiscordRestError(0, "PARAMS_UNSUPPORTED", `媒体文件超过下载上限(${maxBytes} bytes): ${url}`);
		}

		const buffer = Buffer.from(await res.arrayBuffer());
		if (buffer.byteLength > maxBytes) {
			throw new DiscordRestError(0, "PARAMS_UNSUPPORTED", `媒体文件超过下载上限(${maxBytes} bytes): ${url}`);
		}

		return buffer;
	}
}

function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
