import type { SessionType } from "../../entity/session";
import type { BotEvent } from "./event";

/**
 * 交互创建事件(按钮点击)
 * @optional 该事件为可选, 部分平台不支持按钮或按钮仅支持跳转没有回调
 * @alpha 该事件处于试验阶段
 */
export interface InteractionCreateEvent extends BotEvent {
	/** 交互创建事件的type */
	type: "interaction.create";

	/**
	 * 互动id
	 *
	 * 兼作ACK凭证(interaction.respond动作需要)与部分平台的被动回复凭证
	 */
	interactionId: string;

	/** 被点击组件的id(发送按钮时声明的组件id) */
	componentId: string;

	/**
	 * 按钮的回传值
	 *
	 * 即发送按钮时写入的data字段原样回传(跳转型按钮不会产生本事件)。
	 * 回传值可能迟到/重复/过期(部分平台凭证限时/一次性), 涉及写操作的
	 * 插件应自行做幂等判断
	 */
	data: string;

	/** 点击者的框架id, 从UserManager获取 */
	senderId: string;
	/** 点击者昵称 */
	senderName?: string;

	/** 会话窗口类型 */
	sessionType: SessionType;
	/** 会话id */
	sessionId: string;
	/** 会话名称, 尽量提供, 无法提供时不填 */
	sessionName?: string;

	/**
	 * 交互所在消息的id
	 *
	 * 平台提供不了时不填(表示未知), 如QQ群聊/单聊场景的回调不携带所在
	 * 消息id, 不要编造; 插件不应假定该字段必然存在
	 */
	messageId?: string;
}
