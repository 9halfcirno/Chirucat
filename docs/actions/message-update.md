# MessageUpdate

## 概述

该Action表示更新一条已发送消息的内容, 对应Action类型`message.update`

典型用途是按钮交互后的状态刷新(如点击后按钮变灰、面板内容更新)。该Action为可选实现: 平台不支持更新已发送消息时(如QQ官方机器人没有对应接口), 适配器返回`ACTION_UNSUPPORTED`失败响应, **不要因为个别平台缺功能而隐瞒或假装成功**; 调用方(插件)应能接受失败并降级(如另发一条新消息)

更新的对象必须是**本Bot自己发送的消息**: 目标消息id应来自`message.send`响应的`id`字段, 或[`Interaction`对象](../objects/interaction.md)的`messageId`(平台提供时)

## 结构

```ts
interface MessageUpdate {
	type: "message.update";
	// 目标消息所在的会话框架id(会话uuid)
	session: string;
	// 目标消息的平台消息id
	id: string;
	// 更新后的消息内容
	message: string | MessageBlock[];
	// 更新后的按钮形态, 可选; 不传表示按钮保持不变(仅更新正文)
	buttons?: ButtonRow[];
}
```

### 字段

- `type`: 固定为`message.update`
- `session`: 目标消息所在会话的框架id(会话uuid), 适配器应使用[`ctx.session.query`](../plugin/contexts/adapter.md)解析为平台会话后再操作
- `id`: 目标消息的平台消息id
- `message`: 更新后的消息内容, 语义与[`message.send`](message-send.md)的`message`一致; 更新是**整体替换**而不是增量追加, 平台上不可增量的部分(如QQ的markdown)以平台语义为准
- `buttons`: 更新后的按钮形态, 语义与[`message.send`](message-send.md)的`buttons`一致; 不传时保持原按钮不变

## 响应

该Action响应成功时返回:

```ts
{
	success: true;
}
```

失败时返回:

```ts
{
	success: false;
	error: string;
	code: ActionErrorCode;  // 平台不支持更新时为 "ACTION_UNSUPPORTED"
}
```

## 处理示例

参考Discord适配器的处理方式(已省略错误包装):

```ts
// 更新自己发的消息不需要 interaction token, 直接走消息编辑接口
const res = await fetch(`${BASE_URL}/channels/${info.id}/messages/${action.id}`, {
	method: "PATCH",
	headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
	body: JSON.stringify({
		content: newContent,
		components: renderRows(action.buttons) // ButtonRow[] -> ActionRow[]
	})
}).then(r => r.json());
return { success: true };
```

需要注意:

- 平台不支持更新(如QQ)时返回`{ success: false, code: "ACTION_UNSUPPORTED" }`, 让调用方明确感知能力边界并自行降级
- 消息内容与按钮是整体替换语义; 平台对不可增量修改的部分(文本长度上限、组件总数上限等)的限制由适配器校验, 超限时返回失败
- 更新目标必须是本Bot发送的消息, 编辑他人消息的平台(如有)权限校验失败同样返回失败响应
