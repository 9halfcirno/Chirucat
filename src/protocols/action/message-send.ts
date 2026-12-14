import type { ButtonRow } from "../button";
import type { MessageBlockSend } from "../message-block";

/**
 * 向指定会话发送一条消息
 * @baseline 最基础的Bot交互Action
 */
export interface MessageSend {
	type: "message.send";

	/** 目标会话 */
	session: string;

	/** 消息内容 */
	message: string | MessageBlockSend[];

	/** 引用的消息 */
	quote?: string | null;

	/**
	 * 挂载在消息上的按钮, 可选
	 *
	 * 按钮是消息的附属结构而非正文的一部分, 与message任意组合(纯文本
	 * 字符串也能带按钮); 平台对按钮有额外形态要求时(如QQ要求按钮必须
	 * 挂载在markdown消息上)由适配器负责满足
	 */
	buttons?: ButtonRow[];
}

export type MessageSendResponse = {
	/** 成功发送后生成的消息 ID */
	id: string;

	/** 如果该消息支持被引用，返回引用凭证 */
	token?: string;
}