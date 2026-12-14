import type {
	NoticeCallbackEntry,
	PluginNoticeAPI,
	PluginNoticeCallback,
	NoticeMatcher,
} from "../types";
import type { NoticeEvent, NoticeEventOf, NoticeEventType } from "../../../entity/notice";

/**
 * 通知匹配 API 实现: 将 (匹配器, 处理器) 注册进 PluginContext 的回调表
 *
 * 与 MessageAPI 的分工一致, 这里只负责登记, 实际执行在上下文完成。
 * `on` 的收窄发生在类型层; 运行期就是一次 event.type 比对的匹配器。
 */
export class NoticeAPI implements PluginNoticeAPI {
	constructor(private register: (entry: NoticeCallbackEntry) => void) { }

	on<E extends NoticeEventType>(type: E, handler: PluginNoticeCallback<NoticeEventOf<E>>): void {
		this.register({
			matcher: (notice) => notice.event.type === type,
			// 匹配器已保证事件类型, 收窄是安全的; strictFunctionTypes 下参数
			// 逆变对不上, 这里显式断言一次
			handler: handler as PluginNoticeCallback
		});
	}

	all(handler: PluginNoticeCallback): void {
		this.register({ matcher: () => true, handler });
	}

	match(predicate: NoticeMatcher, handler: PluginNoticeCallback): void {
		this.register({ matcher: predicate, handler });
	}
}
