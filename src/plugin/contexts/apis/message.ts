import type { Message } from "../../../entity/message";
import type { MessageCallbackEntry, PluginMessageAPI, PluginMessageCallback } from "../types";


export type MessageCallbackRegister = (entry: MessageCallbackEntry) => MessageCallbackUnregister;

export type MessageCallbackUnregister = () => void;

/**
 * 消息匹配 API 实现: 将 (匹配器, 处理器) 注册进 PluginContext 的回调表
 */
export class MessageAPI implements PluginMessageAPI {
	constructor(
		private register: MessageCallbackRegister,
	) { }

	all(handler: PluginMessageCallback): MessageCallbackUnregister {
		return this.register({ matcher: () => true, handler });
	}
	exact(text: string, handler: PluginMessageCallback): MessageCallbackUnregister {
		return this.register({ matcher: (msg) => msg.text === text, handler });
	}
	prefix(prefix: string, handler: PluginMessageCallback): MessageCallbackUnregister {
		return this.register({ matcher: (msg) => msg.text.startsWith(prefix), handler });
	}
	suffix(postfix: string, handler: PluginMessageCallback): MessageCallbackUnregister {
		return this.register({ matcher: (msg) => msg.text.endsWith(postfix), handler });
	}
	includes(text: string, handler: PluginMessageCallback): MessageCallbackUnregister {
		return this.register({ matcher: (msg) => msg.text.includes(text), handler });
	}
	regex(regexp: RegExp, handler: PluginMessageCallback): MessageCallbackUnregister {
		return this.register({ matcher: (msg) => regexp.test(msg.text), handler });
	}
	match(predicate: (msg: Message) => boolean, handler: PluginMessageCallback): MessageCallbackUnregister {
		return this.register({ matcher: predicate, handler });
	}
}
