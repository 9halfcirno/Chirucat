# 插件适配器上下文

该上下文为适配器插件上下文, 提供了主动触发事件和处理BotAction的能力, 同时继承了[`PluginContext`](./normal.md)使也具备普通插件能力(但是也不要什么都写成适配器类型插件)

该上下文提供以下能力

- [Bot双向通信](#bot双向通信)
- [逃生舱发布](#逃生舱发布escape)
- [用户和会话信息转换](#用户和会话信息转换)

## Bot双向通信

### bot对象

该对象非`Bot`实例, 而是对Bot核心方法的封装

该对象在[基础信息](./normal.md#bot对象)的基础上还有以下方法:

- `dispatch(event: BotEvent)`: 向Bot发送一个事件, 实现平台 -> Bot ([事件指路](../../events/index.md))

- `onAction(handler: (action: BotAction, extra: Record<string, any>) => Promise<ActionResponse>)`: 注册Bot动作处理, 以实现Bot -> 平台通信 ([Action指路](../../actions/index.md))

  处理器**必须返回一个响应对象**(`{ success: true, ... }` 或 `{ success: false, error, code }`)。
  动作已由框架按事件来源的适配器路由到本上下文, 所以返回 `undefined` 会被当作"未处理"
  (`ADAPTER_UNHANDLED`), 调用方只会看到一个没有原因的失败。

- `dispatchPlatformEvent(event: Record<string, any>)`: 派发平台原生事件(逃生舱), 见[发布与取用](../adapter.md#逃生舱)

  只投递给订阅了本适配器的插件(含服务插件); 派发的是平台原始包, 框架不解析其形状。
  已被协议建模的事件请走`dispatch`, 不要让同一份数据有两条到达消费者的路。

## 逃生舱发布(escape)

- `ctx.escape = value`: 把一份对象发布到**本Bot范围的逃生舱注册表**(`ctx.exports` 在适配器上不再作为别名, 读写都会抛出 `StateError`, 以免与普通插件的能力导出混淆)

与[普通插件的exports](./normal.md#插件间导入导出exportsrequire)不同, 适配器的导出**不进`require`注册表**:
它绑定在事件来源上, 消费者只能经`entity.escape()` / `ctx.adapterEscape()`取用(见[逃生舱](../adapter.md#逃生舱))。
这是刻意的 —— 避免插件为了拿逃生舱在`dependencies`里写死某个适配器, 把软耦合变成硬依赖。

发布随上下文生命周期释放: 适配器卸载即失效, 重载后新发布的导出自动接替, 订阅者无感。

## 用户和会话信息转换

### user对象

该对象的额外方法用于用户平台信息 <-> 账号uuid 的转换

由于框架使用账号uuid + 跨平台uuid, 所以要实现双向通信必须使用该对象

该对象在[基础方法](./normal.md#user对象)的基础上还有以下方法:

- `resolve(platform: string, id: string): string`: 传入平台名和用户平台id, 返回用户账号uuid, 在构建事件时必须使用该 `resolve` 方法做转换

### session对象

该对象实现 平台聊天窗口 <-> 会话uuid 的转换

在构建事件/向平台发送请求时必须使用该对象做转换

该对象在[基础方法](./normal.md#session对象)的基础上还有以下方法:

- `resolve(platform: string, type: string, id: string): string`: 传入平台名, 聊天窗口类型和会话平台id, 返回会话uuid, 在构建事件时必须使用该 `resolve` 方法做转换

---

**在编写适配器插件时, 请务必遵守所有规则! 以防出现严重问题**

能力越大, 责任越大