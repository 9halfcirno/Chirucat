import type { SessionType } from "../../entity/session";
import type { BotEvent } from "./event";

/**
 * 会话成员增加事件(不含 Bot 自身, Bot 自身见 session.add)
 * @optional 该事件为可选, 因为不一定所有平台都会提供
 * @alpha 该事件正在设计阶段
 */
export interface MemberAddEvent extends BotEvent {
	/** 会话成员增加的type */
	type: "member.add";

	/** 成员的框架id */
	memberId: string;

	/**
	 * 成员昵称。
	 * 平台不提供时缺省(如QQ开放平台仅提供脱敏openid), 不要伪造空串或占位名。
	 */
	memberName?: string;

	/**
	 * 操作者框架id: 将成员加入会话的用户。
	 * 自主入群(扫码/主动申请)时可能没有操作者, 缺省。
	 */
	operatorId?: string;
	/** 操作者昵称 */
	operatorName?: string;

	/** 会话窗口类型 */
	sessionType: SessionType;
	/** 会话id */
	sessionId: string;
	/** 会话名称, 尽量提供 */
	sessionName?: string;
}

/**
 * 会话成员减少事件(不含 Bot 自身, Bot 自身见 session.remove)
 * @optional 该事件为可选, 因为不一定所有平台都会提供
 * @alpha 该事件正在设计阶段
 */
export interface MemberRemoveEvent extends BotEvent {
	/** 会话成员移除的type */
	type: "member.remove";

	/** 成员的框架id */
	memberId: string;

	/**
	 * 成员昵称。
	 * 平台不提供时缺省(如QQ开放平台仅提供脱敏openid), 不要伪造空串或占位名。
	 */
	memberName?: string;

	/**
	 * 成员移除的方式, 平台不提供时缺省表示未知
	 * - `leave` 主动退出
	 * - `kick` 被群主/管理员移出
	 * - `ban` 被封禁(平台有独立封禁事件时适配器可能单独发, 此处兜底)
	 */
	reason?: "leave" | "kick" | "ban";

	/** 操作者框架id: 执行移除的用户, 主动退群时缺省 */
	operatorId?: string;
	/** 操作者昵称 */
	operatorName?: string;

	/** 会话窗口类型 */
	sessionType: SessionType;
	/** 会话id */
	sessionId: string;
	/** 会话名称, 尽量提供 */
	sessionName?: string;
}
