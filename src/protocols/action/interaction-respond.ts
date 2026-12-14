/**
 * 对一次用户互动(按钮点击)进行ACK回应
 * @optional 没有ACK语义的平台(如KOOK)应实现为直接返回成功空响应的no-op, 插件不需要按平台分支处理
 * @alpha 该动作处于试验阶段
 */
export interface InteractionRespond {
	type: "interaction.respond";

	/** 互动id, 来自 interaction.create 事件的 interactionId */
	id: string;

	/** 回应状态, 缺省为 success; 仅部分平台支持区分(如QQ的code 0=成功/1=失败) */
	status?: "success" | "failure";

	/**
	 * 提示文案, 平台不支持时由适配器丢弃(如QQ仅接受状态码)
	 */
	text?: string;
}

export type InteractionRespondResponse = {};
