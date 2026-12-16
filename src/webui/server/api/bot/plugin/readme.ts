import fs from "fs/promises";
import path from "path";
import type { WebUIAPI } from "../../../types";
import { fail, requireBot, requireCore } from "../../_shared";

/**
 * 获取插件README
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

		// README.md 是插件目录的静态文件, 实时读: 缓存在实体上会在文件变动后
		// 一直陈旧(扫描保留旧实体时不会重读), 只有重启重建实体才恢复
		let readme: string;
		try {
			readme = await fs.readFile(path.resolve(plugin.path, "README.md"), "utf-8");
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			fail(
				code === "ENOENT" ? 404 : 500,
				code === "ENOENT"
					? `插件 ${id} 没有 README.md`
					: `读取插件 ${id} 的 README.md 失败: ${e instanceof Error ? e.message : String(e)}`,
			);
		}

		return {
			success: true,
			readme,
		};
	},
}

export default api;
