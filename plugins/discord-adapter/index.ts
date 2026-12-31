import type { AdapterContext } from "../../src/plugin/contexts/adapter-context";
import { ActionRouter, InteractionAckManager, registerDiscordActions, type DiscordActionDeps } from "./actions";
import { ChannelCache } from "./cache";
import type { DiscordCodecDeps } from "./codec";
import { DEFAULT_RECONNECT_INTERVAL, DEFAULT_SEND_TIMEOUT, DEFAULT_API_BASE, DEFAULT_GATEWAY_URL, INTERACTION_ACK_TIMEOUT, MAX_SEND_TIMEOUT, PLATFORM } from "./constants";
import { DiscordGateway } from "./gateway";
import { buildDiscordEvent, isModelledDispatch, type DiscordEventContext } from "./events";
import { ProxyPool } from "./proxy";
import { DiscordRest } from "./rest";
import type { DiscordGuild, DiscordSettings } from "./types";

/**
 * Discord 适配器
 *
 * 通过 Gateway WebSocket 接收事件, REST API 发送动作。
 *
 * 分工:
 * - {@link DiscordGateway} 管线路(连接/心跳/RESUME/重连)
 * - {@link DiscordRest} 管接口调用(鉴权/429/multipart)
 * - {@link buildDiscordEvent} 管平台 -> 框架的事件转换
 * - `actions` 管框架 -> 平台的接口调用
 * - {@link ChannelCache} 从 GUILD_CREATE 攒频道/服务器名(sessionName)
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
 * 非法值回落到默认值, 并夹在硬上限内: 配置只是便利, 不该让一次发送无限挂着。
 */
function readSendTimeout(ctx: AdapterContext): number {
	const value = Number(ctx.config.get("sendTimeout", DEFAULT_SEND_TIMEOUT));
	if (!Number.isFinite(value) || value <= 0) return DEFAULT_SEND_TIMEOUT;
	return Math.min(value, MAX_SEND_TIMEOUT);
}

class DiscordAdapter {
	private readonly ctx: AdapterContext;
	/** 逃生舱的 request 通道要用; 仅在本文件内消费, 不外传实例 */
	readonly rest: DiscordRest;
	private readonly cache = new ChannelCache();
	readonly gateway: DiscordGateway;
	private readonly actionDeps: DiscordActionDeps;
	/** 代理调度器池: REST 与 Gateway 共用, 卸载时销毁 */
	private readonly proxyPool = new ProxyPool();
	/** 互动ACK去重: 显式 respond 与兜底 ACK 的竞争收口 */
	private readonly ackManager = new InteractionAckManager();
	/** 互动id -> 兜底 ACK 定时器与凭证 */
	private readonly ackTimers = new Map<string, { token: string; timer: ReturnType<typeof setTimeout> }>();

	constructor(ctx: AdapterContext) {
		this.ctx = ctx;
		const logger = ctx.logger;

		// 平台标识双向转换: 收要向框架登记账号, 发要还原成平台 id
		const codec: DiscordCodecDeps = {
			resolveUserId: (platformId) => ctx.user.resolve(PLATFORM, platformId),
			resolvePlatformId: (userId) => {
				const info = ctx.user.query(userId);
				return info?.platform === PLATFORM ? info.id : null;
			}
		};

		this.rest = new DiscordRest({
			logger,
			getSettings: () => this.readSettings(),
			proxy: this.proxyPool
		});

		this.gateway = new DiscordGateway({
			logger,
			getSettings: () => this.readSettings(),
			proxy: this.proxyPool,
			onDispatch: (type, data) => void this.handleDispatch(type, data),
			onReady: (selfId) => {
				// Bot 自身的框架账号在 READY 时就落地, 不用等第一条消息
				ctx.user.resolve(PLATFORM, selfId);
			}
		});

		this.actionDeps = {
			ctx,
			rest: this.rest,
			logger,
			cache: this.cache,
			// 每次发送时重新读取, 配置变更无需重载插件
			getSendTimeout: () => readSendTimeout(ctx),
			ack: this.ackManager
		};

		// 事件构建的依赖(纯转换 + 缓存读取, 每次派发时组装)
		this.eventDeps = {
			codec,
			resolveSessionId: (type, platformId) => ctx.session.resolve(PLATFORM, type, platformId),
			selfId: this.gateway.selfPlatformId,
			sessionName: (guildId, channelId) => this.cache.sessionName(guildId, channelId),
			guildName: (guildId) => this.cache.guildName(guildId),
			options: {
				sessionTypes: this.readSessionTypes(),
				ignoreSelf: readBoolean(ctx, "ignoreSelf", true)
			}
		};
	}

	/** 事件构建依赖; selfId 与过滤配置在派发时刷新 */
	private eventDeps: DiscordEventContext;

	/** 注册动作处理器并开始连接 */
	start(): void {
		const router = registerDiscordActions(new ActionRouter(this.ctx.logger));

		// 处理器必须返回响应对象; ActionRouter 已保证任何路径都给出响应
		this.ctx.bot.onAction((action, extra) => router.dispatch(action, extra, this.actionDeps));

		// 连接参数变更后立即重建连接, 否则要等下一次重连(或重载插件)才生效
		this.ctx.config.watch((key) => {
			if (key === "token" || key === "gatewayUrl" || key === "intents" || key === "proxyUrl") {
				this.gateway.restart();
			}
		});

		this.gateway.start();
		this.ctx.logger.log("适配器已启动");
	}

	/** 卸载: 关闭连接并释放缓存与代理连接池 */
	async stop(): Promise<void> {
		this.gateway.stop();
		this.cache.clear();
		for (const entry of this.ackTimers.values()) clearTimeout(entry.timer);
		this.ackTimers.clear();
		this.ackManager.destroy();
		await this.proxyPool.destroyAll();
	}

	/** 记录一次运行时错误(由插件模块的 error 钩子调用) */
	reportError(e: unknown): void {
		this.ctx.logger.error(`运行时错误: ${e instanceof Error ? e.message : String(e)}`);
	}

	/** 组装连接参数; 连接与重连时都会重新读取, 使配置改动生效 */
	private readSettings(): DiscordSettings {
		const interval = Number(this.ctx.config.get("reconnectInterval", DEFAULT_RECONNECT_INTERVAL));

		return {
			token: readString(this.ctx, "token"),
			intents: readIntents(this.ctx),
			sessionTypes: this.readSessionTypes(),
			ignoreSelf: readBoolean(this.ctx, "ignoreSelf", true),
			reconnect: readBoolean(this.ctx, "reconnect", true),
			reconnectInterval: Number.isFinite(interval) && interval > 0 ? interval : DEFAULT_RECONNECT_INTERVAL,
			apiBase: readString(this.ctx, "apiBase", DEFAULT_API_BASE) || DEFAULT_API_BASE,
			gatewayUrl: readString(this.ctx, "gatewayUrl", DEFAULT_GATEWAY_URL) || DEFAULT_GATEWAY_URL,
			sendTimeout: readSendTimeout(this.ctx),
			proxyUrl: readString(this.ctx, "proxyUrl")
		};
	}

	/** 允许派发的会话类型 */
	private readSessionTypes(): string[] {
		const value = this.ctx.config.get("sessionTypes", ["channel", "private"]);
		return Array.isArray(value) ? value.map(String) : ["channel", "private"];
	}

	/**
	 * Gateway dispatch 分拣: 已建模的转框架事件, 未建模的走逃生舱
	 */
	private async handleDispatch(type: string, data: any): Promise<void> {
		// GUILD_CREATE: 先喂缓存再转发逃生舱(它未被框架建模, 但含服务器全量频道)
		if (type === "GUILD_CREATE") {
			this.cache.rememberGuild(data as DiscordGuild);
			this.ctx.bot.dispatchPlatformEvent({ type, d: data, adapter: "discord" });
			return;
		}

		// selfId 与过滤配置每次派发时刷新: READY 时序晚于首条消息也拿得到最新值
		this.eventDeps.selfId = this.gateway.selfPlatformId;
		this.eventDeps.options = {
			sessionTypes: this.readSessionTypes(),
			ignoreSelf: readBoolean(this.ctx, "ignoreSelf", true)
		};

		const built = buildDiscordEvent(type, data, this.eventDeps);

		// 已建模的事件只有一条路(框架事件), 被过滤/缺字段的属于残缺或被裁掉的事件,
		// 不转发 —— 被丢弃的消息不该从逃生舱里漏出来二次现身
		if (!built && !isModelledDispatch(type)) {
			this.ctx.bot.dispatchPlatformEvent({ type, d: data });
			return;
		}
		if (!built) return;
		// Discord 要求 3 秒内回应互动, 插件不保证调 ack(): 派发时武装兜底定时器
		if (built.type === "interaction.create") {
			const token = built.extra?.interaction_token;
			if (typeof token === "string" && token) this.armAckFallback(built.interactionId, token);
		}
		this.ctx.bot.dispatch(built);
	}

	/**
	 * 互动ACK兜底
	 *
	 * 超时前无人 respond(含失败释放的)则自动 ACK 成功态(type 6 静默, 用户端
	 * 不出现"交互失败"提示)。
	 * 注意: 若触发时显式 respond 尚未完成/未到达, 由 ackManager 去重; 一旦显式
	 * respond 先行 claim 成功, 这里会直接跳过并顺手清掉定时器。
	 */
	private armAckFallback(interactionId: string, token: string): void {
		if (this.ackTimers.has(interactionId)) return;
		const timer = setTimeout(() => {
			this.ackTimers.delete(interactionId);
			if (this.ackManager.has(interactionId)) return;
			this.ackManager.claim(interactionId);
			this.rest.request("POST", `/interactions/${interactionId}/${token}/callback`, { json: { type: 6 } })
				.catch((e) => {
					// 兜底 ACK 也可能失败(网络/凭证过期): 释放标记让后续显式 respond 仍可尝试
					this.ackManager.release(interactionId);
					const msg = e instanceof Error ? e.message : String(e);
					this.ctx.logger.warn(`互动 ${interactionId} 兜底ACK失败: ${msg}`);
				});
		}, INTERACTION_ACK_TIMEOUT);
		timer.unref();
		this.ackTimers.set(interactionId, { token, timer });
	}
}

/** 从配置的 intents 复选框列表算出位或值 */
function readIntents(ctx: AdapterContext): number {
	const INTENT_VALUES: Record<string, number> = {
		GUILDS: 1 << 0,
		// 特权 intent: 需要在开发者门户开启 Server Members Intent,
		// 否则连接会被 4014 拒绝(致命关闭码, 见 constants.ts)
		GUILD_MEMBERS: 1 << 1,
		GUILD_MESSAGES: 1 << 9,
		DIRECT_MESSAGES: 1 << 12,
		MESSAGE_CONTENT: 1 << 15
	};

	const value = ctx.config.get("intents", Object.keys(INTENT_VALUES));
	if (!Array.isArray(value)) return 0;

	let intents = 0;
	for (const item of value) {
		const bit = INTENT_VALUES[String(item)];
		if (bit !== undefined) intents |= bit;
	}
	return intents;
}

/** 当前活动的适配器实例; 插件模块是单例, enable/disable 成对调用 */
let adapter: DiscordAdapter | null = null;

export default {
	enable(ctx: AdapterContext) {
		adapter = new DiscordAdapter(ctx);

		// 逃生舱: 发布适配器私有能力面(未建模事件的原始流在 handleDispatch 转发)
		ctx.escape = {
			/** 原始调用通道: 任意 Discord REST 端点, 走统一的鉴权与 429 处理 */
			request: <T = any>(method: string, path: string, options?: { json?: Record<string, unknown>; form?: import("undici").FormData; timeoutMs?: number }) =>
				adapter!.rest.request<T>(method, path, options),
			/** 本 Bot 的平台 id(Bot 用户 snowflake); 尚未 READY 时为空 */
			get selfPlatformId(): string | null {
				return adapter?.gateway.selfPlatformId ?? null;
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
