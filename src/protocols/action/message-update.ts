import type { ButtonRow } from "../button";
import type { MessageBlockSend } from "../message-block";

/**
 * 更新一条已发送消息的内容
 * @optional 平台不支持更新已发送消息时(如QQ官方机器人没有对应接口), 适配器返回 ACTION_UNSUPPORTED, 调用方应能接受失败并降级(如另发一条新消息)
 * @alpha 该动作处于试验阶段
 */
export interface MessageUpdate {
	type: "message.update";

	/** 目标消息所在的会话 */
	session: string;

	/** 目标消息的平台消息id, 来自 message.send 响应的 id 或互动事件的 messageId */
	id: string;

	/** 更新后的消息内容, 更新是整体替换而不是增量追加 */
	message: string | MessageBlockSend[];

	/** 更新后的按钮形态, 可选; 不传表示按钮保持不变(仅更新正文) */
	buttons?: ButtonRow[];
}

export type MessageUpdateResponse = {};
