import type { AdapterContext } from "../../src/plugin/contexts/adapter-context";
import { ActionRouter, registerOb11Actions, type Ob11ActionDeps } from "./actions";
import type { Ob11CodecDeps } from "./codec";
import { DEFAULT_RECONNECT_INTERVAL, DEFAULT_SEND_TIMEOUT, MAX_SEND_TIMEOUT, PLATFORM } from "./constants";
import { Ob11Connection } from "./connection";
import { buildOb11Event, isUnmodelledEvent } from "./events";
import { ContentFilter } from "./filters";
import { IdentityCache } from "./identity";
import { readSendDelay } from "./send-delay";
import type { Ob11Settings, OneBotEvent } from "./types";

/**
 * OneBot11 适配器
 *
 * 通过正向 WebSocket 接入 OneBot11 实现(如 NapCat / Lagrange / LLOneBot)。
 *
 * 分工:
 * - {@link Ob11Connection} 管线路(连接/重连/API 调用)
 * - {@link buildOb11Event} 管平台 -> 框架的事件转换
 * - `actions` 管框架 -> 平台的接口调用
 *
 * 这里只做装配与生命周期, 新增能力时优先改对应模块。
 */

/** 从配置读一个字符串项 */
function readString(ctx: AdapterContext, key: string, fallback = ""): string {
	const value = ctx.config.get(key);
	return typeof value === "string" ? value.trim() : fallback;
}

/** 从配置读一个布尔项 */
function readBoolean(ctx: AdapterContext, key: string, fallback: boolean): boolean {
	const value = ctx.config.get(key, fallback);
	return typeof value === "boolean" ? value : fallback;
}

/**
 * 从配置读发送超时(ms)
 *
 * 非法值回落到默认值, 并夹在硬上限内: 配置只是便利, 不该让一条发送无限挂着。
 */
function readSendTimeout(ctx: AdapterContext): number {
	const value = Number(ctx.config.get("sendTimeout", DEFAULT_SEND_TIMEOUT));
	if (!Number.isFinite(value) || value <= 0) return DEFAULT_SEND_TIMEOUT;
	return Math.min(value, MAX_SEND_TIMEOUT);
}

class Ob11Adapter {
	private readonly ctx: AdapterContext;
	/** 逃生舱的 callApi 通道要用; 仅在本文件内消费, 不外传实例 */
	readonly connection: Ob11Connection;
	private readonly contentFilter: ContentFilter;
	private readonly identities = new IdentityCache();
	private readonly codec: Ob11CodecDeps;
	private readonly actionDeps: Ob11ActionDeps;

	constructor(ctx: AdapterContext) {
		this.ctx = ctx;
		const logger = ctx.logger;

		this.contentFilter = new ContentFilter(logger);

		// 平台标识双向转换: 收要向框架登记账号, 发要还原成平台 id
		this.codec = {
			resolveUserId: (platformId) => ctx.user.resolve(PLATFORM, platformId),
			resolvePlatformId: (userId) => {
				const info = ctx.user.query(userId);
				return info?.platform === PLATFORM ? info.id : null;
			}
		};

		this.connection = new Ob11Connection({
			logger,
			getSettings: () => this.readSettings(),
			onEvent: (event) => this.handleEvent(event)
		});

		this.actionDeps = {
			ctx,
			connection: this.connection,
			codec: this.codec,
			logger,
			// 每次发送时重新读取, 配置变更无需重载插件
			getSendDelay: () => readSendDelay(ctx.config),
			// 发送超时也每次重读: 视频类大包需要更长的等待
			getSendTimeout: () => readSendTimeout(ctx)
		};
	}

	/** 注册动作处理器并开始连接 */
	start(): void {
		const router = registerOb11Actions(new ActionRouter(this.ctx.logger));

		// 处理器必须返回响应对象; ActionRouter 已保证任何路径都给出响应
		this.ctx.bot.onAction((action, extra) => router.dispatch(action, extra, this.actionDeps));

		// 连接参数变更后立即重建连接, 否则要等下一次重连(或重载插件)才生效
		this.ctx.config.watch((key) => {
			if (key === "url" || key === "accessToken") this.connection.restart();
		});

		this.connection.start();
		this.ctx.logger.log("适配器已启动");
	}

	/** 卸载: 关闭连接并释放缓存 */
	stop(): void {
		this.connection.stop();
		this.contentFilter.clear();
		this.identities.clear();
	}

	/** 记录一次运行时错误(由插件模块的 error 钩子调用) */
	reportError(e: unknown): void {
		this.ctx.logger.error(`运行时错误: ${e instanceof Error ? e.message : String(e)}`);
	}

	/** 组装连接参数; 连接与重连时都会重新读取, 使配置改动生效 */
	private readSettings(): Ob11Settings {
		const interval = Number(this.ctx.config.get("reconnectInterval", DEFAULT_RECONNECT_INTERVAL));

		return {
			url: readString(this.ctx, "url"),
			accessToken: readString(this.ctx, "accessToken"),
			reconnect: readBoolean(this.ctx, "reconnect", true),
			reconnectInterval: Number.isFinite(interval) && interval > 0 ? interval : DEFAULT_RECONNECT_INTERVAL
		};
	}

	/** 允许派发的会话类型 */
	private readSessionTypes(): string[] {
		const value = this.ctx.config.get("sessionTypes", ["private", "group"]);
		return Array.isArray(value) ? value.map(String) : ["private", "group"];
	}

	/** 平台事件 -> 框架事件 -> 派发; 未建模的事件类型原样转发给逃生舱订阅者 */
	private async handleEvent(event: OneBotEvent): Promise<void> {
		const built = await buildOb11Event(event, {
			codec: this.codec,
			resolveSessionId: (type, platformId) => this.ctx.session.resolve(PLATFORM, type, platformId),
			identities: this.identities,
			selfId: this.connection.selfPlatformId,
			options: {
				sessionTypes: this.readSessionTypes(),
				atOnly: readBoolean(this.ctx, "atOnly", false),
				ignoreSelf: readBoolean(this.ctx, "ignoreSelf", true),
				contentFilter: this.contentFilter,
				contentFilterEnabled: this.ctx.config.get("contentFilter", false),
				filterRules: this.ctx.config.get("filterRules", [])
			}
		}, this.connection);

		// 未建模类型(含未建模的 notice): 交给逃生舱订阅者;
		// 已建模但被过滤/缺字段的属于残缺或被裁掉的事件, 不转发 ——
		// 已建模的事件只有一条路(框架事件), 被丢弃的消息不该从逃生舱里漏出来二次现身
		if (!built && isUnmodelledEvent(event)) {
			this.ctx.bot.dispatchPlatformEvent(event);
			return;
		}
		if (!built) return;
		this.ctx.bot.dispatch(built);
	}
}

/** 当前活动的适配器实例; 插件模块是单例, enable/disable 成对调用 */
let adapter: Ob11Adapter | null = null;

export default {
	enable(ctx: AdapterContext) {
		adapter = new Ob11Adapter(ctx);

		// 逃生舱: 发布适配器私有能力面(未建模事件的原始流在 handleEvent 转发)。
		// 未连接时 callApi 由连接层自身报错, 这里不另造状态判断。
		ctx.escape = {
			/** 原始调用通道: 任意 OneBot11 动作, 走连接层的 echo 配对与超时 */
			callApi: <T = any>(action: string, params: Record<string, unknown>): Promise<T> =>
				adapter!.connection.callApi<T>(action, params),
			/** 本 Bot 的平台 id(self_id); 尚未登录时为空 */
			get selfPlatformId(): string | null {
				return adapter?.connection.selfPlatformId ?? null;
			}
		};

		adapter.start();
	},

	disable() {
		adapter?.stop();
		adapter = null;
	},

	error(e: unknown) {
		adapter?.reportError(e);
	}
};
