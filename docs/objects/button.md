# Button对象

## 概述

该对象表示消息上挂载的一个交互按钮

**按钮不是消息块, 不进入消息正文流**。各平台的按钮在结构上都是消息的附属结构(QQ挂在markdown底部的keyboard、Discord的components、Telegram的inline_keyboard), 且与正文任意组合(纯文本也能带按钮)。因此协议把按钮做成[`message.send`](../actions/message-send.md)的独立`buttons`字段, 按"行的数组"组织, 与各平台的行结构直接对应

接收侧没有按钮块: 收到的消息里携带按钮形态时, 适配器直接丢弃, 不转换为消息块

## 结构

```ts
interface ButtonRow {
	// 一行按钮
	buttons: ButtonSend[];
}

interface ButtonSend {
	// 按钮文字
	label: string;
	// 跳转型按钮的URL
	url?: string;
	// 回调型按钮的回传值; 用户点击后经 interaction.create 事件原样回传
	data?: string;
	// 按钮样式, 缺省由适配器决定
	style?: "primary" | "secondary" | "success" | "danger";
	// 平台特有字段: 如QQ的permission/click_limit/visited_label、Discord的disabled等
	extra?: Record<string, any>;
}
```

### 约定

- `url`与`data`互斥: 都不填时按钮无行为, 适配器应丢弃; 同时填写时以适配器的校验结果为准(建议返回失败, 让调用方修正)
- 跳转型按钮(`url`)**不会**产生[`interaction.create`事件](../events/interaction-create.md), 只有回调型按钮会
- 行结构上限因平台而异: QQ最多5行、每行最多5个; Discord ActionRow每行最多5个组件, 一行内放非按钮组件时会占满整行。超限时适配器校验并返回失败或丢弃超出部分, 由适配器在能力范围内决定
- 回调值容量各平台差异极大(Telegram 64字节, Slack 2000字符), `data`应放短id或引用, 真实状态存框架侧
- 平台特有参数一律放`extra`(逃生舱设计, 与消息块的`extra`同理念), 协议不为单个平台扩字段
