import type { Bot } from "../bot/bot";
import type { InteractionRespond } from "../protocols/action/interaction-respond";
import type { ButtonRow } from "../protocols/button";
import type { InteractionCreateEvent } from "../protocols/event/interaction";
import type { MessageBlockSend } from "../protocols/message-block";
import type { BotEventMeta } from "../protocols/events";
import { Entity } from "./entity";
import type { User } from "./user";

/**
 * 按钮点击的回应选项
 */
export interface InteractionReplyOption {
	/** 引用指定Token的消息回复; 交互事件本身不携带引用凭证, 只支持字符串Token */
	quote?: string;
	/** 挂载在回复消息上的按钮, 平台不支持时由适配器丢弃 */
	buttons?: ButtonRow[];
}

/**
 * 一次用户交互(按钮点击)
 *
 * 由 interaction.create 事件创建。按钮的路由就是组件id与回传值: 发送按钮的
 * 插件自己定义 componentId 与 data, 接收回调时按同样的约定匹配即可
 */
export class Interaction extends Entity {
	/** 互动id, 兼作ACK凭证; 部分平台还兼作被动回复凭证 */
	id: string;

	/** 被点击组件(按钮)的id */
	componentId: string;

	/** 按钮回传值, 即发送时写入的data字段原样回传 */
	data: string;

	/**
	 * 交互所在消息的id
	 *
	 * 平台提供不了时为undefined(未知), 不要假定它必然存在(QQ群聊/单聊的
	 * 回调就不携带)
	 */
	messageId: string | undefined;

	session: {
		id: string;
		name: string;
		type: InteractionCreateEvent["sessionType"];
		unionId: string | null;
	};

	sender: User;

	constructor(event: InteractionCreateEvent, meta: BotEventMeta, bot: Bot) {
		if (event.type !== "interaction.create") throw new TypeError("Interaction只接收 interaction.create 事件, 但是收到 " + event.type + " 事件")
		super(event, meta, bot);
		this.id = event.interactionId;
		this.componentId = event.componentId;
		this.data = event.data;
		this.messageId = event.messageId;

		this.session = {
			id: event.sessionId,
			name: event.sessionName || '',
			type: event.sessionType,
			unionId: this.bot?.core.session?.unionOf(event.sessionId) ?? null,
		}
		this.sender = {
			id: event.senderId,
			name: event.senderName || '',
			unionId: this.bot?.core.user?.getUnion(event.senderId) ?? null,
			permission: 0 // 默认均为0，即没有任何权限
		}
	}

	/**
	 * ACK本次交互
	 *
	 * 通常不需要手动调用: 平台有时限的(如QQ 3秒)由适配器在派发事件时起兜底
	 * 定时器自动ACK成功态; 需要表达失败态或提示文案时才显式调用。
	 * 重复调用无副作用(适配器去重)
	 */
	ack(option?: { status?: InteractionRespond["status"]; text?: string }) {
		return this.action({
			type: "interaction.respond",
			id: this.id,
			// exactOptionalPropertyTypes: 可选字段不显式传 undefined
			...(option?.status ? { status: option.status } : {}),
			...(option?.text !== undefined ? { text: option.text } : {}),
		})
	}

	/**
	 * 向交互发生的会话回复消息
	 *
	 * 语义与 Message.reply 一致。QQ等平台会自动使用被动窗口(以互动id作被动
	 * 凭证), 受平台的被动消息时限与次数限制
	 */
	reply(message: MessageBlockSend[] | string, option?: InteractionReplyOption) {
		return this.action({
			type: "message.send",
			session: this.session.id,
			message,
			quote: option?.quote || null,
			// exactOptionalPropertyTypes: 不传时整个不写该字段
			...(option?.buttons ? { buttons: option.buttons } : {})
		})
	}

	/**
	 * 更新交互所在的消息(如按钮点击后变灰、面板刷新)
	 *
	 * messageId未知或平台不支持更新(返回ACTION_UNSUPPORTED)时会失败, 调用方
	 * 应准备降级方案(如另发一条新消息)
	 */
	updateMessage(message: MessageBlockSend[] | string, buttons?: ButtonRow[]) {
		if (!this.messageId) {
			return Promise.resolve({
				success: false as const,
				error: "平台未提供交互所在消息的id, 无法更新原消息",
				code: "PARAMS_INVALID" as const
			});
		}
		return this.action({
			type: "message.update",
			session: this.session.id,
			id: this.messageId,
			message,
			...(buttons ? { buttons } : {})
		})
	}
}
