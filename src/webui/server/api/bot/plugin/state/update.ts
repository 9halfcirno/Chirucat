import { StateError } from "../../../../../../errors/state-error";
import type { WebUIAPI } from "../../../../types";
import { fail, requireCore, requireRunningBot } from "../../../_shared";
import { buildPluginPayload } from "../../../../plugin-view";

/**
 * 设置Bot的插件状态
 * POST
 * 请求体
 * - bot: 目标bot id
 * - plugin: 目标插件 id
 * Future - global?: 是否为全局中的插件
 * - state: 状态, true or false
 *
 * 返回收敛后的运行态、依赖连带导致状态变化的插件 id(`affected`), 以及收敛后的
 * 完整列表(与服务侧 `service/state/update` 同口径): 连带会同时改变多个插件的
 * 运行态, 且实体可能在此前任何一次扫描中被替换(hasConfig/hasReadme 随之变化),
 * 前端拿权威快照整块重绘, 不做局部对齐 —— 界面与文件不会各说各话。
 */

const api: WebUIAPI = {
	method: "POST",
	auth: true,

	async handler(req, core) {
		const bot = requireRunningBot(requireCore(core), `${req.body.bot}`);

		const id = `${req.body.plugin}`;
		if (!bot.plugin.resolve(id)) fail(404, `目标插件不存在: ${id}`);

		const state = !!req.body.state; // 转布尔

		let result;
		try {
			// 先加载/卸载(含依赖连带), 成功后才把偏好连同连带结果写入 state.json
			result = await bot.setPluginEnabled(id, state);
		} catch (e) {
			if (e instanceof StateError) fail(409, (e as Error).message);
			fail(500, `更改插件状态失败: ${(e as Error).message}`);
		}

		return {
			success: true,
			/** 目标插件收敛后的运行态 */
			state: result.enabled,
			/** 本次被依赖连带改变的插件 id, 用于提示 */
			affected: result.affected,
			// 收敛后的权威快照(running + 分组列表), 前端整块重绘
			...buildPluginPayload(bot),
		};
	},
}

export default api;
