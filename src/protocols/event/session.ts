import type { SessionType } from "../../entity/session";
import type { BotEvent } from "./event";

/**
 * 会话对 Bot 可见事件: Bot 获得了某个会话。
 *
 * 涵盖: Bot被拉入群聊 / Bot加入服务器或频道 / 用户主动发起私聊等。
 * 本事件只表示"获得了会话"这一结果, 不承诺原因, 需要原因时看 operator。
 * @optional 该事件为可选, 因为不一定所有平台都会提供
 * @alpha 该事件正在设计阶段
 */
export interface SessionAddEvent extends BotEvent {
	/** 会话获得的type */
	type: "session.add";

	/** 会话窗口类型 */
	sessionType: SessionType;
	/** 会话id */
	sessionId: string;
	/** 会话名称, 尽量提供 */
	sessionName?: string;

	/** 操作者框架id: 将Bot加入会话/创建会话的用户, 无对应概念时缺省 */
	operatorId?: string;
	/** 操作者昵称 */
	operatorName?: string;
}

/**
 * 会话对 Bot 不可见事件: Bot 失去了某个会话。
 *
 * 涵盖: Bot被移出群聊 / Bot主动退出 / 群解散 / 频道删除等。
 * 注意: 私聊会话在绝大多数平台没有"关闭"概念, 本事件对
 * `sessionType === "private"` 基本不可用, 不要依赖它做清理。
 * @optional 该事件为可选, 因为不一定所有平台都会提供
 * @alpha 该事件正在设计阶段
 */
export interface SessionRemoveEvent extends BotEvent {
	/** 会话移除的type */
	type: "session.remove";

	/** 会话窗口类型 */
	sessionType: SessionType;
	/** 会话id */
	sessionId: string;
	/** 会话名称, 尽量提供 */
	sessionName?: string;

	/**
	 * 失去会话的方式, 平台不提供时缺省表示未知
	 * - `leave` Bot主动退出
	 * - `kick` Bot被移出
	 * - `disband` 会话被解散(群解散)
	 * - `delete` 会话被删除(频道删除)
	 */
	reason?: "leave" | "kick" | "disband" | "delete";

	/** 操作者框架id: 将Bot移出/解散会话的用户, 无对应概念时缺省 */
	operatorId?: string;
	/** 操作者昵称 */
	operatorName?: string;
}
