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

		return {
			success: true,
			readme: service.readme,
		};
	},
}

export default api;
