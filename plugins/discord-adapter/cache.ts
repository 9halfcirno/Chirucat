import type { DiscordGuild } from "./types";

/**
 * 频道信息缓存
 *
 * Discord 的 MESSAGE_CREATE 载荷里只有 channel_id, 没有频道名/服务器名,
 * 而 `sessionName` 建议填 `guild-channel` 格式的可读名字。GUILD_CREATE(登录时
 * 全量下发一次)携带 guild + channels, 从中建索引即可, 不需要为每条消息调 REST。
 *
 * 只做内存缓存: 服务器列表变动(GUILD_CREATE 重发/频道改名)时刷新,
 * 查不到名字时退化为空字符串, 不影响事件派发。
 */
export class ChannelCache {
	/** channelId -> 频道名 */
	private channels = new Map<string, string>();
	/** channelId -> 所属服务器 id(用于按 guild 局部刷新) */
	private channelGuilds = new Map<string, string>();
	/** guildId -> 服务器名 */
	private guilds = new Map<string, string>();

	/** 登记一个 GUILD_CREATE 载荷(重复到达时整体刷新该 guild 的频道) */
	rememberGuild(guild: DiscordGuild): void {
		if (!guild || typeof guild.id !== "string") return;
		const guildId = guild.id;

		if (typeof guild.name === "string") this.guilds.set(guildId, guild.name);

		// 该 guild 名下、本次载荷里已消失的频道自然失效
		const currentIds = new Set<string>();
		for (const channel of guild.channels ?? []) {
			if (channel && typeof channel.id === "string") currentIds.add(channel.id);
		}
		for (const [channelId, owner] of this.channelGuilds) {
			if (owner === guildId && !currentIds.has(channelId)) {
				this.channelGuilds.delete(channelId);
				this.channels.delete(channelId);
			}
		}

		for (const channel of guild.channels ?? []) {
			if (channel && typeof channel.id === "string") {
				this.channels.set(channel.id, typeof channel.name === "string" ? channel.name : "");
				this.channelGuilds.set(channel.id, guildId);
			}
		}
	}

	/** 组装会话显示名: `服务器 # 频道`; 私聊场景传 null guildId, 返回 `# 频道` 或空串 */
	sessionName(guildId: string | null, channelId: string): string {
		const channel = this.channels.get(channelId);
		if (guildId === null) return channel ? `#${channel}` : "";
		const guild = this.guilds.get(guildId);
		if (!guild) return channel ? `#${channel}` : "";
		return channel ? `${guild} # ${channel}` : guild;
	}

	/** 服务器名; 未缓存(登录后新加入的服务器要等 GUILD_CREATE)时为空串 */
	guildName(guildId: string): string {
		return this.guilds.get(guildId) ?? "";
	}

	/**
	 * 只登记一个服务器 id(不带名字/频道)
	 *
	 * 供 REST 回源补查后缓存(guild 反查的 fallback 结果), 让同一个
	 * 未缓存 id 只回源一次; 名字仍以 GUILD_CREATE 载荷为准。
	 */
	rememberGuildId(guildId: string): void {
		if (guildId) this.guilds.set(guildId, this.guilds.get(guildId) ?? "");
	}

	/**
	 * 把一个平台 id 解析为所属服务器 id
	 *
	 * 调用方传入的 id 可能是 guild 本身(成员/会话通知的会话定位到 guild),
	 * 也可能是频道 id(消息会话), 两种都在缓存覆盖范围内; 都未命中时返回
	 * null, 由调用方决定是否回源(REST)补查 —— 线程、登录后新建的频道等
	 * 不在 GUILD_CREATE 载荷里的 id 会走到这条路。
	 */
	guildIdOf(id: string): string | null {
		if (this.guilds.has(id)) return id;
		return this.channelGuilds.get(id) ?? null;
	}

	clear(): void {
		this.channels.clear();
		this.channelGuilds.clear();
		this.guilds.clear();
	}
}
