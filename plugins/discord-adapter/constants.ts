/**
 * Discord 适配器常量
 */

/** 平台标识: 框架 user/session 转换与事件 `platform` 字段都用它 */
export const PLATFORM = "discord";

/** REST API 基地址(v10) */
export const DEFAULT_API_BASE = "https://discord.com/api/v10";

/** Gateway WebSocket 地址(json 编码, 不启用 payload 压缩) */
export const DEFAULT_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";

export const DEFAULT_RECONNECT_INTERVAL = 5000;

/** 普通 API 调用超时 */
export const API_TIMEOUT = 15000;

/** 发送类动作默认超时(大文件上传耗时远超普通调用) */
export const DEFAULT_SEND_TIMEOUT = 60000;

export const MAX_SEND_TIMEOUT = 600000;

/** 一次 429 速率限制最多等待的时间, 超过视为失败 */
export const MAX_RATE_LIMIT_WAIT = 30000;

/** 触发429后的最多重试次数 */
export const RATE_LIMIT_MAX_RETRIES = 2;

/** 媒体下载上限(bytes): 超过直接走"URL 写进正文"的降级路径 */
export const MAX_MEDIA_DOWNLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Gateway op code
 * @see https://discord.com/developers/docs/topics/gateway#payloads-gateway-payload-structure
 */
export const GatewayOp = {
	DISPATCH: 0,
	HEARTBEAT: 1,
	IDENTIFY: 2,
	PRESENCE_UPDATE: 3,
	VOICE_STATE_UPDATE: 4,
	RESUME: 6,
	RECONNECT: 7,
	REQUEST_MEMBERS: 8,
	INVALID_SESSION: 9,
	HELLO: 10,
	HEARTBEAT_ACK: 11
} as const;

/**
 * 致命关闭码: 重连也无济于事, 必须停下来等用户改配置
 * @see https://discord.com/developers/docs/topics/gateway#close-event-codes
 */
export const FATAL_CLOSE_CODES = new Set<number>([
	4004, // 认证失败(token 无效)
	4010, // intents 无效
	4011, // 未授权(需要特权 intent)
	4012, // gateway 版本无效
	4013, // intents 类型无效
	4014  // intents 被禁用(特权 intent 未在门户开启)
]);

/** 消息块对应的默认文件扩展名(上传 multipart 时用) */
export const MEDIA_EXTENSIONS: Record<string, string> = {
	image: "png",
	audio: "mp3",
	video: "mp4"
};

/** 互动(按钮点击)ACK 兜底触发延迟(ms): Discord 硬限制为 3s，留出 1.5s 余量覆盖代理/REST RTT 与派发延迟 */
export const INTERACTION_ACK_TIMEOUT = 1500;
