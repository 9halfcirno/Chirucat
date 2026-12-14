import type { Interaction } from "../entity/interaction";
import type { Bot } from "./bot";

/**
 * 交互处理链
 *
 * 与 MessageHandler 同构, 但没有指令匹配环节: 按钮的路由就是组件id与回传值,
 * 由插件在 ctx.interaction 注册的匹配器完成。名单过滤同样不在这里, 它属于
 * 服务插件的过滤器, 在事件传播阶段(Bot.dispatch -> ServiceHost.filterEvent)
 * 就已把被拦的交互挡在处理链之外。
 */
export class InteractionHandler {

	constructor(private bot: Bot) {

	}

	handle(i: Interaction) {
		// 整条链包一层: 日志/hook任何一环抛错都不该让交互处理中断
		try {
			// Hook 埋点: 交互处理之前, 可被服务插件取消(取消后不触发插件回调)
			if (this.bot.core.hooks.dispatch("before.interaction.handle", i)) return;

			this._logInteraction(i);

			// 没有指令匹配: 直接进入交互回调(Bot 插件在前, 全局服务插件在后)
			this.bot.plugin.handleInteraction(i);
			this.bot.core.services.handleInteraction(i);
		} catch (e) {
			this.bot.logger.error("处理交互时出错:", e);
		}
	}

	private _logInteraction(i: Interaction) {
		try {
			const sinfo = this.bot.core.session?.query(i.session.id);
			this.bot.logger.log(
				`[交互][${i.platform} ${i.session.type}:${i.session.name}(${sinfo?.id || "unknown"})]\n` +
				`<${i.sender.name}(${i.sender.id})> 组件 ${i.componentId}: ${i.data}`
			);
		} catch (e) {
			// 辅助日志不该影响交互主流程
			this.bot.logger.debug(`打印交互日志失败: ${e instanceof Error ? e.message : e}`);
		}
	}
}
