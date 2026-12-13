/**
 * Discord 原始数据结构
 *
 * 只声明适配器实际消费的字段, 其余字段由 `[key: string]: unknown` 放行 ——
 * Discord 的完整结构远大于此, 收紧声明只会让解析层到处做类型体操。
 * 解析层负责对缺失字段做兜底判断, 不信任任何可选字段。
 */

/** Gateway 下行包: `{op, t, s, d}` */
export interface GatewayPayload {
	op: number;
	/** dispatch 的事件名, 仅 op=0 存在 */
	t?: string;
	/** dispatch 序号, 仅 op=0 存在, 用于 RESUME */
	s?: number;
	d?: any;
}

/** Gateway 用户对象(裁剪) */
export interface DiscordUser {
	id: string;
	username?: string;
	/** 全局显示名(2023 年后逐步替代 discriminator) */
	global_name?: string | null;
	bot?: boolean;
	[key: string]: unknown;
}

/** 消息附件 */
export interface DiscordAttachment {
	id: string;
	filename: string;
	content_type?: string;
	size: number;
	url: string;
	proxy_url?: string;
	height?: number | null;
	width?: number | null;
	[key: string]: unknown;
}

/** 频道对象(裁剪, 主要来自 GUILD_CREATE) */
export interface DiscordChannel {
	id: string;
	/** 频道类型: 0 文本, 5 公告(文本类); 其余暂不消费 */
	type?: number;
	name?: string;
	guild_id?: string;
	[key: string]: unknown;
}

/** 服务器对象(裁剪, 来自 GUILD_CREATE) */
export interface DiscordGuild {
	id: string;
	name?: string;
	channels?: DiscordChannel[];
	[key: string]: unknown;
}

/** Discord 消息对象(裁剪) */
export interface DiscordMessage {
	id: string;
	channel_id: string;
	guild_id?: string | null;
	author?: DiscordUser;
	/** 成员信息(仅服务器消息, nick 优先于 username 展示) */
	member?: { nick?: string | null; [key: string]: unknown };
	/** 消息类型: 0 默认, 19 回复; 其余为系统消息, 适配器不派发 */
	type?: number;
	content?: string;
	timestamp?: string;
	mentions?: DiscordUser[];
	attachments?: DiscordAttachment[];
	/** 被回复的消息(回复消息且 Bot 有权限时下发) */
	referenced_message?: DiscordMessage | null;
	/** webhook 消息携带, author.id 与 webhook 相关 */
	webhook_id?: string;
	[key: string]: unknown;
}

/** MESSAGE_DELETE 载荷 */
export interface DiscordMessageDelete {
	id: string;
	channel_id: string;
	guild_id?: string | null;
}

/** READY 载荷(裁剪) */
export interface DiscordReady {
	user?: DiscordUser;
	session_id?: string;
	guilds?: unknown[];
	[key: string]: unknown;
}

/** GUILD_CREATE 载荷即 DiscordGuild */

/** 连接参数(由配置读取) */
export interface DiscordSettings {
	token: string;
	/** gateway intents 数值(位或) */
	intents: number;
	/** 允许派发的会话类型 */
	sessionTypes: string[];
	ignoreSelf: boolean;
	reconnect: boolean;
	reconnectInterval: number;
	apiBase: string;
	gatewayUrl: string;
	sendTimeout: number;
	/** HTTP(S) 代理地址, 空串直连; Gateway 与 REST 都走它 */
	proxyUrl: string;
}
