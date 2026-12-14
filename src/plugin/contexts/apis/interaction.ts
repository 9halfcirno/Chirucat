import type { Interaction } from "../../../entity/interaction";
import type { InteractionCallbackEntry, PluginInteractionAPI, PluginInteractionCallback } from "../types";

/**
 * 交互匹配 API 实现: 将 (匹配器, 处理器) 注册进 PluginContext 的回调表
 */
export class InteractionAPI implements PluginInteractionAPI {
	constructor(private register: (entry: InteractionCallbackEntry) => void) { }

	all(handler: PluginInteractionCallback): void {
		this.register({ matcher: () => true, handler });
	}
	on(componentId: string, handler: PluginInteractionCallback): void {
		this.register({ matcher: (i) => i.componentId === componentId, handler });
	}
	prefix(prefix: string, handler: PluginInteractionCallback): void {
		this.register({ matcher: (i) => i.data.startsWith(prefix), handler });
	}
	includes(text: string, handler: PluginInteractionCallback): void {
		this.register({ matcher: (i) => i.data.includes(text), handler });
	}
	regex(regexp: RegExp, handler: PluginInteractionCallback): void {
		this.register({ matcher: (i) => regexp.test(i.data), handler });
	}
	match(predicate: (i: Interaction) => boolean, handler: PluginInteractionCallback): void {
		this.register({ matcher: predicate, handler });
	}
}
