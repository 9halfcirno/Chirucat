# InteractionCreateEvent

## 概述

该事件表示用户点击了消息上的交互组件(按钮), 对应事件类型`interaction.create`

平台侧用户点击按钮后, 适配器将平台推送的互动事件转换为该事件并派发给Bot; 事件同样经过[服务插件的事件过滤器](../plugin/contexts/service.md#event对象), 通过过滤后 Bot 依据该事件创建[`Interaction`对象](../objects/interaction.md), 并进入交互处理流程(**没有指令匹配环节**, 按钮的路由就是组件id与回传值, 分发给插件在`ctx.interaction`注册的回调)

该事件为可选事件: 部分平台不支持按钮, 或按钮仅支持跳转没有回调(如企微群机器人), 这类适配器不会派发该事件

## 结构

### 通用字段

该事件继承[`BotEvent`](event.md)的全部字段(`type`, `time`, `platform`, `extra`), 其中:

- `type`: 固定为`interaction.create`

### 专属字段

- `interactionId`: 互动id。兼作ACK凭证(`interaction.respond`动作需要)与部分平台的被动回复凭证, 必填
- `componentId`: 被点击组件的id(发送按钮时声明的组件id), 必填
- `data`: 按钮的回传值, 即发送按钮时写入的`data`字段原样回传(跳转型按钮不会产生本事件)
- `senderId`: 点击者的框架id(账号uuid), 应使用[`ctx.user.resolve`](../plugin/contexts/adapter.md)从平台id转换得到
- `senderName`: 点击者昵称, 平台给不出时不填
- `sessionType`: 会话窗口类型, 值为`private`(私聊), `group`(群聊), `channel`(频道)其中之一
- `sessionId`: 会话框架id(会话uuid), 应使用[`ctx.session.resolve`](../plugin/contexts/adapter.md)从平台会话id转换得到
- `sessionName`: 会话名称, 尽量提供, 无法提供时不填
- `messageId`: 交互所在消息的id。**平台提供不了时不填**(表示未知), 如QQ群聊/单聊场景的回调不携带所在消息id, 不要编造; 插件不应假定该字段必然存在

### 与Interaction实体的字段对应

派发后创建的`Interaction`实体与事件的字段对应关系如下(完整结构见[Interaction对象](../objects/interaction.md)):

- `interactionId` -> `id`
- `componentId` -> `componentId`
- `data` -> `data`
- `messageId` -> `messageId`
- `senderId`/`senderName` -> `sender.id`/`sender.name`
- `sessionId`/`sessionType` -> `session.id`/`session.type`

## 构造示例

参考QQ适配器收到互动事件(`INTERACTION_CREATE`, type=11 消息按钮)后的构造方式:

```ts
// 仅映射 type=11 消息按钮回调; 其他互动类型(快捷菜单/消息反馈/授权等)不在按钮协议范围
if (payload.type !== 11) return;
const resolved = payload.data.resolved;
// 必填字段缺失则丢弃该事件
if (!payload.id || !resolved?.button_data) return;

ctx.bot.dispatch({
	type: "interaction.create",
	interactionId: payload.id, // 裸UUID: 互动回执 PUT /interactions/{id} 用它
	componentId: resolved.button_id,
	data: resolved.button_data,
	messageId: resolved.message_id, // 仅频道场景有值; 群/单聊场景 resolved 不携带, 保持不填
	senderId: ctx.user.resolve("qq", payload.group_member_openid || payload.user_openid),
	sessionType: payload.scene === "group" ? "group" : payload.scene === "c2c" ? "private" : "channel",
	sessionId: ctx.session.resolve("qq", sessionType, payload.group_openid || payload.user_openid),
	time: Date.now(),
	extra: {
		// 被动回复凭证: 事件id(网关信封形态, 官方"与 msg_id 二选一"),
		// 平台自行管理时效(40034026 event_id已过期)
		event_id: envelopeId,
		// 互动回执凭证(裸UUID), interaction.respond 动作从 extra 取用
		interaction_id: payload.id
	},
	platform: "qq",
	source: payload
})
```

需要注意:

- `senderId`和`sessionId`必须通过[`ctx.user.resolve`/`ctx.session.resolve`](../plugin/contexts/adapter.md)完成平台信息到框架id的转换, 不能直接填入平台原始id
- `messageId`平台给不出时**不要编造**, 插件侧以`undefined`表示未知(与`mentionedSelf`的约定一致)
- **ACK时限由适配器自行管理**, 框架不感知平台时限: 有时限的平台(如QQ指令回调类3秒)应在派发事件时记录时间并起兜底定时器, 超时前无人响应则自动ACK成功态; 同时对`interaction.respond`做去重(同一互动id只能回应一次), 见[interaction.respond](../actions/interaction-respond.md)
