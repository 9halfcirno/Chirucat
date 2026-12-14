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

	clear(): void {
		this.channels.clear();
		this.channelGuilds.clear();
		this.guilds.clear();
	}
}
