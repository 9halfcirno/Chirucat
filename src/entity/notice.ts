import type { Bot } from "../bot/bot";
import type { MemberAddEvent, MemberRemoveEvent } from "../protocols/event/member";
import type { SessionAddEvent, SessionRemoveEvent } from "../protocols/event/session";
import type { BotEventMeta } from "../protocols/events";
import type { Session } from "./session";
import type { User } from "./user";
import { Entity } from "./entity";

/** 通知类事件: 无消息体的状态变更通知(成员/会话生命周期) */
export type NoticeEvent =
	| MemberAddEvent
	| MemberRemoveEvent
	| SessionAddEvent
	| SessionRemoveEvent;

/** 通知类事件的 type 判别值 */
export type NoticeEventType = NoticeEvent["type"];

/** 按事件 type 取对应的事件形状 */
export type NoticeEventOf<E extends NoticeEventType> = Extract<NoticeEvent, { type: E }>;

/** 成员类通知事件: 有"被通知的成员"概念的事件 */
export type MemberNoticeEvent = MemberAddEvent | MemberRemoveEvent;

/**
 * 通知实体
 *
 * 由成员/会话生命周期事件(member.add / member.remove / session.add /
 * session.remove)创建。单个实体承载全部通知类事件, 具体形状由 `event.type`
 * 判别: 刻意**不**为每类事件派生子类 —— 它们之间没有行为差异, 只有字段差异,
 * 子类只会得到几份字段转发样板。插件侧的类型收窄由注册入口完成:
 * `ctx.notice.on("member.remove", (n) => n.event.reason)` 里 `n.event`
 * 自动收窄为 `MemberRemoveEvent`, 写起来与子类无异。
 *
 * 实体替插件做好两类反查, 不要拿着 `event.memberId` 之类再去问设施:
 * - `user`: 被通知的成员(含 unionId); 仅 member.* 事件有,
 *   session.* 事件没有"被通知的成员", 为 null
 * - `operator`: 操作者(拉人/踢人/解散等), 事件未提供时为 null
 *
 * v1 是只读实体: 通知没有 msg_id, 只能走主动消息, 发送能力涉及被动窗口
 * 等适配器细节, 留待单独设计; `meta.adapter` 已随 Entity 带上, 为将来
 * 加行为留好了路。
 */
export class Notice<E extends NoticeEvent = NoticeEvent> extends Entity {
	/** 触发本通知的协议事件, 按 type 判别收窄 */
	readonly event: E;

	/** 通知发生的会话 */
	session: Session;

	/**
	 * 被通知的成员(含 unionId), 形状与 Message.sender 一致
	 *
	 * 仅 member.* 事件携带; session.* 事件没有对应成员, 为 null。
	 * 昵称平台不提供时为空字符串, 与 Message.sender 的约定一致
	 */
	readonly user: E extends MemberNoticeEvent ? User : null;

	/**
	 * 操作者(含 unionId): 将成员加入/移出、创建/解散会话的用户
	 *
	 * 事件未提供操作者(如自主入群)时为 null
	 */
	readonly operator: User | null;

	constructor(event: NoticeEvent, meta: BotEventMeta, bot: Bot) {
		if (!NOTICE_EVENT_TYPES.includes(event.type)) {
			throw new TypeError(
				"Notice只接收通知类事件(member.add/member.remove/session.add/session.remove), " +
				"但是收到 " + event.type + " 事件"
			);
		}
		super(event, meta, bot);
		this.event = event as E;

		this.session = {
			id: event.sessionId,
			name: event.sessionName || '',
			type: event.sessionType,
			unionId: this.bot?.core.session?.unionOf(event.sessionId) ?? null,
		};

		this.user = (
			event.type === "member.add" || event.type === "member.remove"
				? {
					id: event.memberId,
					name: event.memberName || "",
					unionId: this.bot?.core.user?.getUnion(event.memberId) ?? null,
					permission: 0
				}
				: null
		) as Notice<E>["user"];

		this.operator = event.operatorId
			? {
				id: event.operatorId,
				name: event.operatorName || "",
				unionId: this.bot?.core.user?.getUnion(event.operatorId) ?? null,
				permission: 0
			}
			: null;
	}
}

/** 通知类事件的 type 清单, 供构造校验使用 */
const NOTICE_EVENT_TYPES: NoticeEventType[] = [
	"member.add",
	"member.remove",
	"session.add",
	"session.remove"
];
