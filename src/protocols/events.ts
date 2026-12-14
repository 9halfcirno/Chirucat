import type { BotEvent } from "./event/event";
import type { InteractionCreateEvent } from "./event/interaction";
import type { MemberAddEvent, MemberRemoveEvent } from "./event/member";
import type { SessionAddEvent, SessionRemoveEvent } from "./event/session";
import type { MessageCreateEvent, MessageDeleteEvent } from "./event/message";

/**
 * 事件的元数据, 如来源适配器等
 */
export type BotEventMeta = {
	/** 适配器插件的id */
	adapter: string;
	/** 接收事件的bot */
	bot: string;
}

export type BotEvents =
	| MessageCreateEvent
	| MessageDeleteEvent
	| InteractionCreateEvent
	| MemberAddEvent
	| MemberRemoveEvent
	| SessionAddEvent
	| SessionRemoveEvent
