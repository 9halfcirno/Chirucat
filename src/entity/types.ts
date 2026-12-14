import type { ButtonRow } from "../protocols/button";
import type { MessageBlockReceive } from "../protocols/message-block";
import type { User } from "./user";

export type MessageReplyOption = {
	/** 引用的消息token/id, 为布尔true时代表引用当前消息; 缺省时不引用 */
	quote?: string | boolean;
	/** 挂载在回复消息上的按钮, 平台不支持时由适配器丢弃 */
	buttons?: ButtonRow[];
}

export type MessageQuote = {
	/** 被引用消息id, 适配器无法提供时不存在 */
	id?: string;
	/** 被引用消息的纯文本内容 */
	text: string;

	/** 被引用消息的富文本块 */
	blocks: Array<MessageBlockReceive>;

	/** 被引用消息的发送者 */
	sender: User;
}