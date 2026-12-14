/**
 * 按钮协议
 *
 * 按钮不是消息块, 不进入消息正文流: 各平台的按钮在结构上都是消息的附属结构
 * (QQ挂在markdown底部的keyboard、Discord的components、Telegram的inline_keyboard),
 * 且与正文任意组合。因此按钮作为 message.send 的独立 buttons 字段传输, 按
 * "行的数组"组织, 与各平台的行结构(QQ rows / Discord ActionRow / Telegram
 * inline_keyboard)直接对应。
 *
 * 接收侧没有按钮块: 收到的消息里携带按钮形态时, 适配器直接丢弃。
 */

/** 一行按钮 */
export interface ButtonRow {
	/** 该行内的按钮, 每行个数上限因平台而异(QQ/Discord均最多5个) */
	buttons: ButtonSend[];
}

/** 单个按钮 */
export interface ButtonSend {
	/** 按钮文字 */
	label: string;

	/** 跳转型按钮的URL; 与 data 互斥 */
	url?: string;

	/**
	 * 回调型按钮的回传值
	 *
	 * 用户点击后经 interaction.create 事件原样回传。各平台容量差异极大
	 * (Telegram callback_data 64字节、Slack value 2000字符), 应放短id或引用,
	 * 真实业务状态存框架侧。与 url 互斥
	 */
	data?: string;

	/** 按钮样式, 缺省由适配器决定 */
	style?: "primary" | "secondary" | "success" | "danger";

	/**
	 * 平台特有字段(逃生舱设计, 与消息块的extra同理念)
	 *
	 * 如QQ的 permission/click_limit/visited_label、Discord的 disabled 等,
	 * 协议不为单个平台扩字段
	 */
	extra?: Record<string, any>;
}
