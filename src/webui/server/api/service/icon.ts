import fs from "fs/promises";
import path from "path";
import type { WebUIAPI } from "../../types";
import { createPluginIdenticonDataUri, fail, findFavicon, requireBot, requireCore } from "../_shared";
import { root } from "../../../../utils/root.js";


/**
 * 获取服务插件图标
 *
 * GET
 * 请求参数
 * - service: 目标服务插件 id
 *
 * 返回插件的icon.png/jpg/ico/gif等
 */
const api: WebUIAPI = {
	method: "GET",
	auth: true,

	async handler(req, c) {
		const core = requireCore(c);

		const id = `${req.query?.plugin}`;
		const service = core.services.resolve(id);
		if (!service) {
			// 没的插件直接报错
			fail(404, `目标服务插件不存在: ${id}`);
		}
		let imgInfo = await findFavicon(service.manifest.path);
		if (!imgInfo) return { type: "image/svg+xml", buffer: createPluginIdenticonDataUri(service.id)};
		let img = await fs.readFile(imgInfo.path);

		return {
			type: imgInfo.mimeType,
			buffer: img
		};
	},
}

export default api;
