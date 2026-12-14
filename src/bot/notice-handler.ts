import type { Notice } from "../entity/notice";
import type { Bot } from "./bot";

/**
 * 通知处理链
 *
 * 与 InteractionHandler 同构: 没有指令匹配环节, 通知由插件在 ctx.notice
 * 注册的匹配器完成路由。名单过滤同样不在这里 —— 它属于服务插件的过滤器,
 * 在事件传播阶段(Bot.dispatch -> ServiceHost.filterEvent)就已把被拦的
 * 通知挡在处理链之外。
 */
export class NoticeHandler {

	constructor(private bot: Bot) {

	}

	handle(n: Notice) {
		// 整条链包一层: 日志任何一环抛错都不该让通知处理中断
		try {
			this._logNotice(n);

			// 进入通知回调(Bot 插件在前, 全局服务插件在后)
			this.bot.plugin.handleNotice(n);
			this.bot.core.services.handleNotice(n);
		} catch (e) {
			this.bot.logger.error("处理通知时出错:", e);
		}
	}

	private _logNotice(n: Notice) {
		try {
			const sinfo = this.bot.core.session?.query(n.session.id);
			this.bot.logger.log(
				`[通知][${n.platform} ${n.session.type}:${n.session.name}(${sinfo?.id || "unknown"})]\n` +
				`${describeNotice(n)}`
			);
		} catch (e) {
			// 辅助日志不该影响通知主流程
			this.bot.logger.debug(`打印通知日志失败: ${e instanceof Error ? e.message : e}`);
		}
	}
}

/** 把一条通知转成一行可读描述 */
function describeNotice(n: Notice): string {
	const event = n.event;
	switch (event.type) {
		case "member.add": {
			const by = event.operatorId ? `, 操作者: ${event.operatorId}` : "";
			return `成员加入: <${event.memberId}${by}>`;
		}
		case "member.remove": {
			const by = event.operatorId ? `, 操作者: ${event.operatorId}` : "";
			return `成员退出: <${event.memberId}> (方式: ${event.reason ?? "未知"}${by})`;
		}
		case "session.add": {
			const by = event.operatorId ? `, 操作者: ${event.operatorId}` : "";
			return `获得会话: ${event.sessionType}/${event.sessionId}${by}`;
		}
		case "session.remove": {
			const by = event.operatorId ? `, 操作者: ${event.operatorId}` : "";
			return `失去会话: ${event.sessionType}/${event.sessionId} (方式: ${event.reason ?? "未知"}${by})`;
		}
	}
}
