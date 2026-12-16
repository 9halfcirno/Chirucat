import fs from "fs/promises";
import path from "path";
import type { WebUIAPI } from "../../types";
import { fail, requireCore } from "../_shared";

/**
 * 获取插件README
 *
 * POST
 * 请求体
 * - service: 目标插件 id
 *
 * 返回插件的README
 */
const api: WebUIAPI = {
	method: "POST",
	auth: true,

	async handler(req, c) {
		const core = requireCore(c);

		const id = `${req.body?.service}`;
		const service = core.services.resolve(id);
		if (!service) {
			fail(
				404,
				`服务插件 ${id} 不存在`,
			);
		}

		// 与 Bot 插件一致: README.md 是目录里的静态文件, 实时读而非实体缓存
		let readme: string;
		try {
			readme = await fs.readFile(path.resolve(service.path, "README.md"), "utf-8");
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			fail(
				code === "ENOENT" ? 404 : 500,
				code === "ENOENT"
					? `服务插件 ${id} 没有 README.md`
					: `读取服务插件 ${id} 的 README.md 失败: ${e instanceof Error ? e.message : String(e)}`,
			);
		}

		return {
			success: true,
			readme,
		};
	},
}

export default api;
