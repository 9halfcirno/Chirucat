import type { WebUIAPI } from "../../../types";
import { fail, requireBot, requireCore, requirePluginConfig } from "../../_shared";

/**
 * 获取插件配置
 *
 * POST
 * 请求体
 * - bot: 目标bot id
 * - plugin: 目标插件 id
 *
 * 返回插件的README
 */
const api: WebUIAPI = {
	method: "POST",
	auth: true,

	async handler(req, core) {
		const bot = requireBot(requireCore(core), `${req.body?.bot ?? ""}`);

		const id = `${req.body?.plugin}`;
		const plugin = bot.plugin.resolve(id);
		if (!plugin) {
			// 未启动过的 Bot 从未扫描插件, 报"插件不存在"会误导
			const scanned = bot.plugin.globalPlugins.size + bot.plugin.botPlugins.size;
			fail(
				404,
				scanned === 0
					? `Bot ${bot.id} 尚未扫描插件(需先启动一次), 无法读取插件README`
					: `插件 ${id} 不存在`,
			);
		}
		const { config, define } = await requirePluginConfig(
			plugin, "插件", (p) => bot.plugin.setupConfig(p));

		return {
			success: true,
			readme: plugin.readme,
		};
	},
}

export default api;
