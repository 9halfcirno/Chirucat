import fs from "fs/promises";
import path from "path";
import type { WebUIAPI } from "../../../types";
import { createPluginIdenticonDataUri, fail, findFavicon, requireBot, requireCore } from "../../_shared";
import { root } from "../../../../../utils/root.js";


/**
 * 获取插件图标
 *
 * GET
 * 请求参数
 * - bot: 目标bot id
 * - plugin: 目标插件 id
 *
 * 返回插件的icon.png/jpg/ico/gif等
 */
const api: WebUIAPI = {
	method: "GET",
	auth: true,

	async handler(req, core) {
		const bot = requireBot(requireCore(core), `${req.query?.bot ?? ""}`);

		const id = `${req.query?.plugin}`;
		const plugin = bot.plugin.resolve(id);
		if (!plugin) {
			// 没的插件报错！
			fail(404, `目标插件不存在: ${id}`);
		}
		let imgInfo = await findFavicon(plugin.manifest.path);
		if (!imgInfo) return { type: "image/svg+xml", buffer: createPluginIdenticonDataUri(plugin.id) };
		let img = await fs.readFile(imgInfo.path);

		return {
			type: imgInfo.mimeType,
			buffer: img
		};
	},
}

export default api;
