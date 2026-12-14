# InteractionRespond

## 概述

该Action表示对一次用户互动(按钮点击)进行ACK回应, 对应Action类型`interaction.respond`

插件通常不直接构造该Action, 而是通过[`Interaction`对象](../objects/interaction.md)的`ack`方法触发。该Action为可选实现: 没有ACK语义的平台(如KOOK)收到后直接返回成功空响应即可, 插件不需要按平台分支处理

## 结构

```ts
interface InteractionRespond {
	type: "interaction.respond";
	// 互动id, 来自 interaction.create 事件的 interactionId
	id: string;
	// 回应状态, 缺省为 success
	status?: "success" | "failure";
	// 提示文案, 平台不支持时由适配器丢弃
	text?: string;
}
```

### 字段

- `type`: 固定为`interaction.respond`
- `id`: 互动id, 适配器凭它调用平台的ACK接口
- `status`: 回应状态, 仅部分平台支持区分(如QQ的code 0=成功/1=失败); 不支持的平台一律按成功处理
- `text`: 提示文案, 仅部分平台支持(如Telegram的toast); QQ这类"仅状态码"的平台会丢弃该字段并记debug日志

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
	code: ActionErrorCode;  // 统一错误码, 定义见 src/protocols/errors.ts
}
```

## 处理示例

参考QQ适配器的处理方式(已省略错误包装):

```ts
// 去重: 同一 interaction_id 只能回应一次, 重复 respond 直接 no-op 返回成功
if (responded.has(action.id)) return { success: true };

const res = await fetch(`${BASE_URL}/interactions/${action.id}`, {
	method: "PUT",
	headers: { Authorization: `QQBot ${token}`, "Content-Type": "application/json" },
	body: JSON.stringify({
		// QQ 仅接受状态码, 不接受文案: text 在此被丢弃
		code: action.status === "failure" ? 1 : 0
	})
}).then(r => r.json());

responded.add(action.id); // 实际应使用带TTL的容器, 参见注意事项
return { success: true };
```

需要注意:

- **ACK时限是平台语义, 归适配器全权负责**, 框架不感知时限: 有时限的平台(如QQ指令回调类场景3秒)应在[派发 interaction.create 事件](../events/interaction-create.md)时起兜底定时器, 超时前无人respond则自动ACK成功态, 避免用户端一直loading
- **幂等去重必须实现**: 框架/插件可能对同一互动多次respond(显式ack与兜底ACK竞争), 平台侧同一互动id只能回应一次, 重复回应应静默返回成功。去重容器需带TTL(至少覆盖平台时限, 建议到分钟级以覆盖迟到调用)
- `text`在"仅状态码"的平台(QQ)上丢弃, 丢弃时记debug日志, 不要因此返回失败
- 无ACK语义的平台(KOOK等)应实现为直接返回`{ success: true }`的no-op, 让插件代码可以无分支地统一调用
