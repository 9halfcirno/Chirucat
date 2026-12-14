# Interaction对象

## 概述

该对象继承自[`Entity`](entity.md), 由[`interaction.create`事件](../events/interaction-create.md)创建, 表示用户的一次组件交互(按钮点击)

按钮的路由就是组件id与回传值: 发送按钮的插件自己定义`componentId`与`data`, 接收回调时按同样的约定匹配即可, 发送与接收在同一插件内闭环

## 结构

除继承来的属性外, 该对象还拥有以下属性

### 字段

- `id`: 互动id。兼作ACK凭证, 部分平台还兼作被动回复凭证
- `componentId`: 被点击组件(按钮)的id
- `data`: 按钮回传值, 即发送时写入的`data`字段原样回传
- `messageId`: 交互所在消息的id; 平台提供不了时为`undefined`(未知), **不要假定它必然存在**(例如QQ群聊/单聊的回调就不携带)
- `sender`: 点击者信息
  - `id`: 点击者账号uuid
  - `unionId`: 点击者跨平台uuid
  - `name`: 点击者昵称
  - `permission`: 点击者权限等级
- `session`: 交互发生的会话信息
  - `id`: 会话uuid
  - `type`: 会话类型, 值为`private`, `group`, `channel`其中之一
  - `unionId`: 该会话所属的逻辑会话组ID, 未登记时为`null`

### 方法

- `ack(option?: { status?: "success" | "failure"; text?: string }): Promise<void>`: ACK本次交互。**通常不需要手动调用**: 平台有时限的(如QQ 3秒)由适配器在派发事件时起兜底定时器自动ACK成功态; 需要表达失败态或提示文案时才显式调用。重复调用无副作用(适配器去重)
- `reply(msg: string | MessageBlock[], option?): Promise<void>`: 向交互发生的会话回复消息, 语义与[`Message.reply`](message.md#方法)一致。QQ等平台会自动使用被动窗口(以互动id作被动凭证), 受平台的被动消息时限与次数限制
- `updateMessage(msg: string | MessageBlock[], buttons?: ButtonRow[]): Promise<void>`: 更新交互所在的消息(如按钮点击后变灰、面板刷新)。`messageId`为未知或平台不支持更新(如QQ, 返回`ACTION_UNSUPPORTED`)时会失败, 调用方应准备降级方案(如另发一条新消息)

## 使用注意

- **回传值可能迟到、重复、过期**: 部分平台的互动凭证是限时的(如企微的ResponseCode 72小时内有效且只能用一次), 按钮点击也可能被用户多次触发。涉及写操作的回调应对同一`(componentId, senderId)`做幂等/防重放判断, 不要假设"一个按钮只被点一次"
- 回传值容量各平台差异极大(Telegram `callback_data` 仅64字节, Slack `value` 可到2000字符), `data`里应放**短id或引用**, 真实业务状态存框架侧(`ctx.kv`/`ctx.memory`), 不要把大对象塞进按钮
- 仅跳转型按钮(url按钮)不会产生交互回调, 不会进入本流程
