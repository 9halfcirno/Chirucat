import { WebSocket } from "undici";
import type { Dispatcher } from "undici";
import type Logger from "../../src/utils/logger";
import { FATAL_CLOSE_CODES, GatewayOp } from "./constants";
import type { DiscordSettings, GatewayPayload } from "./types";

/**
 * Discord Gateway WebSocket 连接
 *
 * 负责线路本身: 连接/IDENTIFY/HEARTBEAT/RESUME/重连, 以及致命关闭码的识别。
 * 下行的 dispatch 事件通过 {@link DiscordGatewayOptions.onDispatch} 交出去,
 * 本类不解析业务事件 —— 与 {@link Ob11Connection} 一样只关心"线路"。
 *
 * 协议要点:
 * - HELLO(op=10) 下发 heartbeat_interval, 之后按时发 HEARTBEAT(op=1);
 *   一个周期内没收到 HEARTBEAT_ACK(op=11) 就视为线路已死, 主动断开重连
 * - dispatch 包的 `s` 序号与 READY 的 `session_id` 攒下来,
 *   断线后先尝试 RESUME(op=6) 恢复会话, 失败(INVALID_SESSION d=false)才重新 IDENTIFY
 * - RECONNECT(op=7) / 非致命关闭码: 保留会话重连
 * - 4004/4010/4011/4013/4014 等致命关闭码: token 或 intents 有问题, 停止重连
 */

export interface GatewayOptions {
	logger: Logger;
	/** 每次连接时读取, 使配置改动能在下一次连接生效 */
	getSettings: () => DiscordSettings;
	/** 代理调度器: proxyUrl 非空时 Gateway 走代理 */
	proxy: { get: (proxyUrl: string) => Dispatcher | undefined };
	/** 平台 dispatch 事件回调(t 为事件名, d 为载荷) */
	onDispatch: (t: string, d: any) => void;
	/** READY 后回调(拿到自身用户 id), RESUME 成功不会重复触发 */
	onReady: (selfId: string) => void;
}

export class DiscordGateway {
	private socket: WebSocket | null = null;
	private reconnectTimer: NodeJS.Timeout | null = null;
	private heartbeatTimer: NodeJS.Timeout | null = null;
	/** 心跳检测定时器: 距上次 ACK 超过一个周期则断开 */
	private heartbeatTimeoutTimer: NodeJS.Timeout | null = null;

	private stopped = true;
	private connecting = false;

	/** 会话状态: 支撑 RESUME */
	private sessionId: string | null = null;
	private lastSeq: number | null = null;

	/** 机器人自身用户 id, 来自 READY */
	private selfId: string | null = null;

	constructor(private readonly options: GatewayOptions) { }

	/** 机器人自身平台 id, 未 READY 时为 null */
	get selfPlatformId(): string | null {
		return this.selfId;
	}

	/** 是否处于可用会话(READY 或 RESUMED 之后) */
	get ready(): boolean {
		return this.selfId !== null;
	}

	start(): void {
		this.stopped = false;
		this.connect();
	}

	/** 停止: 关闭线路、清掉全部定时器, 之后不再重连 */
	stop(): void {
		this.stopped = true;
		this.clearTimers();
		this.closeSocket();
		// 卸载后放弃会话: 插件重载是全新生命周期, RESUME 旧会话反而会收到错位的事件
		this.sessionId = null;
		this.lastSeq = null;
		this.selfId = null;
	}

	/** 用最新配置重建连接(token/intents 变更后调用) */
	restart(): void {
		if (this.stopped) return;
		this.clearTimers();
		this.closeSocket();
		this.connect();
	}

	// -------------------- 连接生命周期 --------------------

	private connect(): void {
		if (this.stopped || this.connecting) return;
		this.connecting = true;

		try {
			this.clearTimers();
			this.closeSocket();

			const settings = this.options.getSettings();

			if (!settings.token) {
				this.options.logger.error("未配置 Bot Token, 跳过连接");
				return;
			}

			let socket: WebSocket;
			try {
				const dispatcher = this.options.proxy.get(settings.proxyUrl);
				socket = new WebSocket(settings.gatewayUrl, { dispatcher } as never);
			} catch (e) {
				this.options.logger.error(`创建 Gateway 连接失败: ${errorMessage(e)}`);
				this.scheduleReconnect();
				return;
			}

			this.socket = socket;
			this.options.logger.log("正在连接 Discord Gateway");

			socket.onopen = () => {
				if (this.socket !== socket) return;
				this.options.logger.log("Gateway 连接已建立, 等待 HELLO");
			};

			socket.onmessage = (event) => {
				if (this.socket !== socket) return;
				this.handlePayload(event.data as string);
			};

			socket.onerror = () => {
				if (this.socket !== socket) return;
				this.options.logger.warn("Gateway WebSocket 发生错误");
			};

			socket.onclose = (event) => {
				if (this.socket !== socket) return;
				this.clearHeartbeat();
				this.closeSocket();

				const code = event.code;
				this.options.logger.warn(`Gateway 连接已关闭 (code=${code})`);

				if (FATAL_CLOSE_CODES.has(code)) {
					this.options.logger.error(
						`Discord 拒绝连接(关闭码 ${code}): 请检查 Token 与特权 Intent 是否已在开发者门户开启, 停止重连`
					);
					return;
				}

				this.scheduleReconnect();
			};
		} finally {
			this.connecting = false;
		}
	}

	/** 主动关闭且解绑回调, 避免触发 onclose 的重连逻辑 */
	private closeSocket(): void {
		const socket = this.socket;
		if (!socket) return;
		this.socket = null;
		socket.onopen = null;
		socket.onmessage = null;
		socket.onerror = null;
		socket.onclose = null;
		try {
			socket.close();
		} catch {
			// 已关闭的 socket 会抛错, 忽略
		}
	}

	private scheduleReconnect(): void {
		if (this.stopped) return;
		const settings = this.options.getSettings();
		if (!settings.reconnect) {
			this.options.logger.warn("断线自动重连已关闭");
			return;
		}

		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, settings.reconnectInterval);
	}

	// -------------------- 线路协议 --------------------

	private handlePayload(raw: string): void {
		let payload: GatewayPayload;
		try {
			payload = JSON.parse(raw) as GatewayPayload;
		} catch (e) {
			this.options.logger.warn(`Gateway 下行包解析失败: ${errorMessage(e)}`);
			return;
		}

		switch (payload.op) {
			case GatewayOp.HELLO: {
				const interval = Number(payload.d?.heartbeat_interval);
				this.startHeartbeat(Number.isFinite(interval) && interval > 0 ? interval : 45000);
				this.identifyOrResume();
				break;
			}

			case GatewayOp.HEARTBEAT_ACK:
				this.clearHeartbeatTimeout();
				break;

			case GatewayOp.DISPATCH: {
				if (typeof payload.s === "number") this.lastSeq = payload.s;
				const type = payload.t;
				if (!type) break;

				if (type === "READY") {
					const sessionId = typeof payload.d?.session_id === "string" ? payload.d.session_id : null;
					const userId = typeof payload.d?.user?.id === "string" ? payload.d.user.id : null;
					if (sessionId) this.sessionId = sessionId;

					if (userId) {
						const isNew = this.selfId !== userId;
						this.selfId = userId;
						if (isNew) this.options.onReady(userId);
					}
					this.options.logger.log(`Gateway 会话就绪 (self=${userId ?? "?"})`);
					break;
				}

				if (type === "RESUMED") {
					this.options.logger.log("Gateway 会话已恢复(RESUMED)");
					break;
				}

				this.options.onDispatch(type, payload.d);
				break;
			}

			case GatewayOp.RECONNECT:
				// 服务端要求重连: 保留会话, 主动断开后走 RESUME
				this.options.logger.log("Gateway 要求重连(RECONNECT)");
				this.closeSocket();
				this.scheduleReconnect();
				break;

			case GatewayOp.INVALID_SESSION:
				// d=true: 会话仍可用, 随机 1~5s 后 RESUME; d=false: 会话作废, 重新 IDENTIFY
				if (payload.d !== true) this.sessionId = null;
				setTimeout(() => {
					if (!this.stopped && !this.socket) this.connect();
				}, 1000 + Math.random() * 4000);
				break;

			default:
				break;
		}
	}

	/** HELLO 后决定发 RESUME 还是 IDENTIFY */
	private identifyOrResume(): void {
		const settings = this.options.getSettings();

		if (this.sessionId !== null && this.lastSeq !== null) {
			this.send({
				op: GatewayOp.RESUME,
				d: { token: `Bot ${settings.token}`, session_id: this.sessionId, seq: this.lastSeq }
			});
			this.options.logger.log("正在恢复 Gateway 会话(RESUME)");
			return;
		}

		this.send({
			op: GatewayOp.IDENTIFY,
			d: {
				token: `Bot ${settings.token}`,
				intents: settings.intents,
				properties: {
					os: process.platform,
					browser: "Chirucat",
					device: "Chirucat"
				}
			}
		});
		this.options.logger.log("已发送 IDENTIFY");
	}

	private send(payload: GatewayPayload): void {
		const socket = this.socket;
		if (!socket || socket.readyState !== WebSocket.OPEN) return;
		try {
			socket.send(JSON.stringify(payload));
		} catch (e) {
			this.options.logger.warn(`Gateway 上行包发送失败: ${errorMessage(e)}`);
		}
	}

	// -------------------- 心跳 --------------------

	private startHeartbeat(intervalMs: number): void {
		this.clearHeartbeat();

		this.heartbeatTimer = setInterval(() => {
			// 等待 ACK 期间不再叠加新心跳: 由超时检测断线
			if (this.heartbeatTimeoutTimer) return;
			this.send({ op: GatewayOp.HEARTBEAT, d: this.lastSeq });
			this.armHeartbeatTimeout(intervalMs);
		}, intervalMs);

		// 连接后先发一次心跳, 不等第一个完整周期
		this.send({ op: GatewayOp.HEARTBEAT, d: this.lastSeq });
		this.armHeartbeatTimeout(intervalMs);
	}

	private armHeartbeatTimeout(intervalMs: number): void {
		this.clearHeartbeatTimeout();
		this.heartbeatTimeoutTimer = setTimeout(() => {
			this.heartbeatTimeoutTimer = null;
			this.options.logger.warn("心跳未收到 ACK, 判定线路已死, 主动重连");
			this.closeSocket();
			this.scheduleReconnect();
		}, intervalMs * 1.5);
	}

	private clearHeartbeatTimeout(): void {
		if (this.heartbeatTimeoutTimer) {
			clearTimeout(this.heartbeatTimeoutTimer);
			this.heartbeatTimeoutTimer = null;
		}
	}

	private clearHeartbeat(): void {
		if (this.heartbeatTimer) {
			clearInterval(this.heartbeatTimer);
			this.heartbeatTimer = null;
		}
		this.clearHeartbeatTimeout();
	}

	private clearTimers(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		this.clearHeartbeat();
	}
}

function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}
