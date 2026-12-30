# 服务插件上下文

该上下文为服务插件上下文, 提供**全局作用域**的插件能力 —— 形状与普通插件上下文[`PluginContext`](./normal.md)一致(能力直接挂在 `ctx` 上, 没有嵌套层), 但作用域是整个框架而非某个 Bot

服务插件不属于任何 Bot, 因此该上下文**不提供** Bot 维度能力(`action` / 当前 Bot 视图等); 全局设施经扁平入口(`ctx.user` / `ctx.bots` / `ctx.webui` ...)访问, 见[信息获取](#信息获取)

该上下文提供以下能力

- [全局作用域](#全局作用域)
- [信息获取](#信息获取)
  - [bots对象](#bots对象)
  - [services对象](#services对象)
  - [user对象](#user对象)
  - [session对象](#session对象)
  - [profile对象](#profile对象)
  - [statistics对象](#statistics对象)
  - [webui对象](#webui对象)
- [消息处理](#消息处理)
  - [message对象](#message对象)
  - [command对象](#command对象)
- [Hook](#hook)
  - [hook对象](#hook对象)
- [事件处理](#事件处理)
  - [event对象](#event对象)
- [自带静态资源](#自带静态资源)
- [持久化存储](#持久化存储)
  - [kv对象](#kv对象)
  - [memory对象](#memory对象)
  - [fs对象](#fs对象)
  - [assets对象](#assets对象)
- [其他](#其他)
  - [logger对象](#logger对象)
  - [config对象](#config对象)
  - [paths对象](#paths对象)
  - [插件间导入导出](#插件间导入导出exportsrequire)
  - [适配器逃生舱](#适配器逃生舱adapterescapeonplatformevent)
- [不提供的能力](#不提供的能力)
- [禁忌!!除非你知道你在做什么](#绝对不应触碰的禁忌)

## 全局作用域

上下文里凡是有"注册"语义的能力(`message` / `command` / `event`), 注册的都是**全局表**, 而不是某个 Bot 的:

- `ctx.command` 注册的指令进入全局指令表; 每个 Bot 收到消息后先匹配自己的指令, 未命中再匹配全局指令表;
- `ctx.message` 注册的回调进入全局消息回调; 指令未命中时, 先触发 Bot 插件的消息回调, 再触发服务插件的消息回调;
- `ctx.event` 注册的过滤器作用于**事件传播本身**, 在所有 Bot 的处理链之前生效。

因此一个 `/bind` 这样的全局指令对所有 Bot 都生效, 而处理函数拿到的是**当前收到消息的那个 Bot** 的 `Message` 对象 —— 通过它执行回复、撤回等动作。

被事件过滤器拦下的事件不会进入任何 Bot 的处理链, 因此也不会触发任何插件(含服务插件)的指令与消息回调 —— 框架自带的黑白名单就是这么实现的(见 `services/filter`)。

上下文释放(插件卸载)时, 上述注册项由框架统一清空。

## 信息获取

### 设施入口

下面这些入口都是**扁平的普通包装对象**: 不是 Proxy 视图, 也不是 `Core` 实例。对象上只列出
业务方法, `init` / `close` / `settings` / `internalDB` 这类启动与释放流程**根本不存在** ——
既拿不到, 也不会被 `as any` 变出来。

- [`bots`](#bots对象): 框架里有哪些 Bot, 以及启停它们
- [`services`](#services对象): 有哪些服务插件, 各自什么状态(只读)
- [`webui`](#webui对象): WebUI 注册入口; **未启用 WebUI 时为 `null`**
- [`user`](#user对象) / [`session`](#session对象) / [`profile`](#profile对象) / [`statistics`](#statistics对象): 全局数据设施的视图

包装对象**每次调用时才解析设施**, 因此可以在插件里放心存下来:

```js
export default {
	enable(ctx) {
		const user = ctx.user;          // 存下来没问题, 不需要 getter
		ctx.command.register("whoami", (msg) => msg.reply(user.query(msg.sender.id)?.id ?? "?"));
	}
};
```

同一个上下文里 `ctx.user` 永远是同一个对象(身份稳定), 可以做比较或当 `WeakMap` 键。
数据设施随框架启动建立, 服务插件加载时必然就绪; 框架关闭后再**调用**会抛出 `StateError`,
而不是让你读写一个已释放的实例。

> 黑白名单的 `filterList` 不在 ctx 里: 它已抽离为独立服务插件(`services/filter`), 名单的存储、判定与 WebUI 端点都归它。

### bots对象

不是 `Bot` 实例, 而是只读快照 + 被认可的启停动作

- `list(): BotInfo[]`: 全部已注册 Bot 的快照, 按注册顺序
- `get(id: string): BotInfo | null`: 单个 Bot 的快照, 未注册时为 `null`
- `has(id: string): boolean`: 该 id 的 Bot 是否已注册
- `start(...ids: string[]): Promise<void>`: 启动 Bot; 不传 id 时按期望态启动全部 Bot
- `stop(...ids: string[]): Promise<void>`: 停止 Bot; 不传 id 时按期望态停止全部 Bot

```ts
type BotInfo = {
	id: string;
	name: string | null;    // 展示名; 未配置时为 null
	running: boolean;       // 是否正在运行
	enabled: boolean;       // 持久化期望态: 是否期望启用
}
```

拿到的是快照, 所以没有 `action`、消息处理等 Bot 维度能力; 要操作某个 Bot 的行为, 请通过它发来的 `Message`。

### services对象

服务插件注册表的**只读**视图

- `list(): ServiceInfo[]`: 全部已注册服务插件的快照, 按注册顺序
- `get(id: string): ServiceInfo | null`: 单个服务的快照, 未注册时为 `null`
- `has(id: string): boolean`: 该 id 的服务插件是否已注册
- `enabled(): string[]`: 已启用的服务插件 id, 按注册顺序

```ts
type ServiceInfo = {
	id: string;
	name?: string;
	version: string;
	author?: string;
	description?: string;
	status: "registered" | "loading" | "enabled" | "unloading" | "disabled";
	hasConfig: boolean;     // 是否声明了配置定义
}
```

服务插件的启停带依赖连带(见[持久化启停状态](../service.md#持久化启停状态)), 由框架与 WebUI 编排, 因此这里不提供启停方法 —— 插件不能停用自己或同伴。

> 别和 [`ctx.service`](#插件间导入导出exportsrequire) 混淆: 复数 `services` 是**注册表视图**(看有哪些服务),
> 单数 `service` 是**其他服务插件的导出代理**(取它们提供的功能)。

### user对象

用户标识与跨平台关系的视图

- `get(platform: string, id: string): string | null`: 纯查询, 平台账号 -> 账号 uuid; 不存在时为 `null`
- `resolve(platform: string, id: string): string`: 取或建, 平台账号 -> 账号 uuid(会写入账号记录)
- `has(platform: string, id: string): boolean`: 该平台账号是否已存在
- `query(accountId: string): UserPlatformInfo | null`: 账号 uuid -> 平台信息
- `queryMany(accountIds: string[]): Map<string, UserPlatformInfo>`: 批量反查平台信息
- `getUnion(accountId: string): string | null`: 账号 uuid -> 跨平台 id
- `getLast(accountId: string): string | null`: 账号上一次所在的跨平台 id
- `bind(unionId: string, accountUuid: string): boolean`: 把账号并入指定跨平台 id
- `unbind(unionId: string, accountUuid: string): boolean`: 把账号移出当前跨平台 id, 独立成组
- `restore(accountId: string): string | null`: 回到上一个跨平台 id
- `listMembers(unionId: string): UnionMember[]`: 某跨平台 id 下的全部账号
- `list(query: UserListQuery): { items: UserListItem[]; total: number }`: 分页查询账号列表
- `overview(): UserOverview`: 账号与跨平台 id 的规模概览

```ts
type UserPlatformInfo = {
	id: string;         // 用户平台id
	platform: string;   // 所属平台
}
type UnionMember = UserPlatformInfo & {
	accountId: string;  // 账号 uuid
}
```

`UserListQuery` / `UserListItem` / `UserOverview` 的形状见 `src/internal/user-manager.ts`。

约定: **落账由适配器负责**。适配器收到平台事件时写入账号与会话记录, 服务插件通常只用查询类方法; 需要"取或建"时才用 `resolve`。

### session对象

会话标识的视图

- `get(platform: string, type: SessionType, id: string): string | null`: 纯查询, 平台会话 -> 会话 uuid; 不存在时为 `null`
- `resolve(platform: string, type: SessionType, id: string): string`: 取或建, 平台会话 -> 会话 uuid
- `find(platform: string, type: SessionType, id: string): string | null`: 纯查询, 不存在时为 `null`
- `has(platform: string, type: SessionType, id: string): boolean`: 该平台会话是否已存在
- `query(sessionId: string): SessionPlatformInfo | null`: 会话 uuid -> 平台信息
- `queryMany(ids: string[]): Map<string, SessionPlatformInfo>`: 批量反查平台信息
- `getUnion(sessionId: string): string | null`: 取会话所属逻辑组; 无记录时会分配一个默认组(写入)
- `unionOf(sessionId: string): string | null`: 纯查询逻辑组, 不写入; 无记录时为 `null`
- `listMembers(unionId: string): SessionLinkMember[]`: 列出逻辑组下的全部会话(跨适配器/平台)

```ts
type SessionType = "private" | "group" | "channel"
type SessionPlatformInfo = {
	platform: string;   // 会话所属平台
	type: SessionType;  // 会话类型
	id: string;         // 会话平台id
}

// listMembers 的返回项: 同上, 额外带会话 uuid
// (同一逻辑组里的每个成员各有自己的物理会话 uuid 与平台 id)
type SessionLinkMember = SessionPlatformInfo & { sessionId: string }
```

> 逻辑组(union)是跨适配器的共同标识: 同一个群被 QQBot 与 OneBot11 分别接入时,
> 两边得到不同的会话 uuid, 但经会话绑定后共享同一个 `unionId`。需要“在多个适配器
> 之间对齐同一个会话”的逻辑应该以它为准, 而不是 `session.id`。

### profile对象

用户档案(昵称等展示信息)的视图

- `touch(accountId: string, name: string): void`: 记录一次昵称; 值未变化时不落盘, 空昵称忽略
- `get(accountId: string): UserProfile | null`: 取档案
- `getMany(accountIds: string[]): Map<string, UserProfile>`: 批量取档案

```ts
type UserProfile = {
	accountId: string;  // 账号 uuid
	name: string;       // 昵称
	avatar: string;     // 头像 URL(框架暂无采集来源)
	updatedAt: number;  // 最近一次更新时间(ms)
}
```

### statistics对象

统计的**查询面**; 统计模块被关掉时为 `null`

- `summary(range: StatRange): StatSummary`
- `timeline(range: StatRange, bucketMs: number): StatPoint[]`
- `rank(range: StatRange, by: "session" | "platform", limit?: number): StatRankItem[]`
- `commands(range: StatRange, limit?: number): StatRankItem[]`
- `bots(): string[]`: 统计库里出现过的 Bot id
- `userActivity(userIds: string[], range: StatRange): Map<string, UserActivity>`

```ts
type StatRange = {
	from: number;    // 起始时间(ms)
	to: number;      // 结束时间(ms)
	botId?: string;  // 只看某个 Bot; 缺省为全部
}
```

采集入口(`record` / `recordSend` / `flush` / `close` 等)不开放 —— 它们由框架在消息链路上调用, 放给插件只会干扰统计口径。返回类型见 `src/statistics/types.ts`。

模块可随设置页热开关, 因此每次访问都看一次当前实例: 关掉时这里是 `null`, 之前存下来的对象在调用时会抛 `StateError`。

### webui对象

WebUI 注册入口; **未启用 WebUI 时为 `null`**。运行期可以注册**自己的** HTTP 端点与导航页面:

- `register(route: { path, method, auth?, handler }): () => void`: 注册一个端点, 返回注销函数
- `pages.register(page: PluginPage): () => void`: 注册**活动栏一级导航**页面
- `bot.pages.register(page: PluginPage): () => void`: 注册 **Bot 详情窗口**里的二级导航页面

```js
export default {
	enable(ctx) {
		// 端点落在本插件的命名空间里: POST /service/<插件id>/api/filter_list
		ctx.webui?.register({
			path: "filter_list",   // 相对 /service/<插件id>/api 的单段路径
			method: "POST",
			auth: true,            // 缺省 true
			handler: body => ({ entries: [] })
		});

		// 活动栏一级导航: 模块与资源都在本插件的 public/ 下
		ctx.webui?.pages.register({
			id: "global",            // 本插件内唯一, 单段
			title: "黑白名单",
			icon: "shield.svg",      // 相对 public/
			module: "global.js",     // 相对 public/ 的 ES 模块入口
			styles: ["filters.css"], // 可选: 进入页面时加载, 离开时移除
			order: 50,               // 可选: 越小越靠前(缺省 100)
			menu: [                  // 可选: 二级菜单骨架
				{ title: "全局名单", module: "global.js" },
			],
		});

		// Bot 详情窗口的二级导航: 与"信息 / 插件 / 设置"平级
		ctx.webui?.bot.pages.register({
			id: "filter",
			title: "名单",
			icon: "shield.svg",
			module: "bot.js",
			styles: ["filters.css"],
			order: 30,               // 插在"插件"与"设置"之间
		});
	}
};
```

页面模块就是普通的 ES 模块, 默认导出渲染入口:

```js
// services/filter/public/global.js
export default {
	// 一级导航页面: (容器, SPA 应用对象)
	render(container, app) { container.textContent = "黑白名单"; },
};

// services/filter/public/bot.js
export default {
	// Bot 详情窗口页面: (容器, 当前 Bot, SPA 应用对象)
	render(container, bot, app) { container.textContent = `Bot ${bot.id} 的名单`; },
};
```

也可以导出 `(container, ...) => void` 函数, 或者用模块里的 `sidebar` 字段自己声明二级菜单
(声明了就以它为准, 否则用注册时给的 `menu` 骨架)。页面里可以 `import { getApp } from "/js/spa/framework.js"`
拿到 SPA 应用对象, 从而运行期增删一级导航与二级菜单(见 [WebUI 前端 SPA](../../webui/spa.md))。

约定:

- **命名空间隔离**: 端点注册在 `/service/<插件id>/api/<路径>`, 页面资源注册在 `/service/<插件id>/public/<路径>`。核心的 `/api/*`、别的插件的端点与页面都碰不到, 也顶不掉 —— 插件之间没有共享的路径空间;
- `path`、页面 `id`、菜单 `id` 都必须是**单段**(字母/数字/下划线/连字符); 资源路径必须是**相对 `public/` 的路径**(不能以 `/` 开头, 不能含 `..`) —— 穿越出自己命名空间的写法在注册时就被拒绝;
- `auth` 缺省 `true`, 鉴权与核心 API 走同一套(密码 / 本机免密 / Cookie), 未登录返回 401;
- `handler` 只拿到**已解析的 JSON 请求体**, 返回值按普通 JSON API 的规则写出(`undefined` → 204, `string` → 原样发送, 其余 → JSON); 抛出 `{ err: string, code: number }` 可定制错误响应, `details` 会原样透传;
- 注册返回的注销函数由上下文代管, 插件**不必**自己在 `disable` 里注销; 释放后端点返回 503(服务未启用)而不是 404, **页面则从导航里消失**(前端按清单对账, 已经打开的 Bot 窗口也会当场去掉那一项);
- 同一个 `(插件, 作用域, 页面 id)` 重复注册只换条目 —— 服务停用后重新启用是正常路径, 旧注销不会顶掉新注册;
- WebUI 未启用时 `ctx.webui` 为 `null`, 用 `?.` 跳过即可 —— 服务本身仍应照常工作。

页面模块的 URL 由框架拼装并带 `?v=<清单版本>`: ES 模块按 URL 永久缓存, 没有它"停用再启用"只会拿到旧代码。反过来, 模块**自己 import 的子模块**仍是原 URL, 因此改了插件的多个前端文件后要刷新一次浏览器页面(与核心前端静态资源同性质)。

## 自带静态资源

插件代码目录下的 `public/` 会由框架自动挂到 `/service/<插件id>/public`, 插件不用也无法自己注册静态文件:

```
services/filter/index.ts        -> 端点: /service/chirucat-filter/api/filter_list
services/filter/public/page.js  -> 访问: /service/chirucat-filter/public/page.js
```

静态资源与核心前端一致**不鉴权**(它只是页面用的 js / css / 图片), 真正的数据入口是同一命名空间下的 `/api`。目录不存在就不挂载; 服务停用后该前缀回到 404。

## 消息处理

以下两个对象的**方法签名与普通上下文完全一致**, 差别只在注册目标是全局表(见[全局作用域](#全局作用域)):

### message对象

方法参照[普通上下文的 `message` 对象](./normal.md#message对象); 处理函数收到的是"当前收到消息的那个 Bot"的 `Message`。

### command对象

方法参照[普通上下文的 `command` 对象](./normal.md#command对象)。

`exec(message)` 用全局指令表匹配消息; 传入纯文本时会以 `null` 作为回调的第一个参数(同普通上下文)。

指令别名(把名字写成数组)在全局指令表里同样生效, 且全局限定与 Bot 指令互不干扰: 某个 Bot 自己的指令与全局指令可以同名, 命中时 Bot 指令优先生效, 不会两条一起跑。

> [!NOTICE]
> 别名指令的 `command.name` 是**数组**。在 `before.command.handle` 等拿得到 `command` 的地方判名字时, 不要直接写 `command.name === "xxx"`, 否则别名注册的指令永远匹配不上 —— 改为判断数组包含, 或取 `command.name[0]` 比主名。

## Hook

### hook对象

**仅服务插件可用**。`ctx.event` 干预的是**事件传播本身**(实体构造之前), 而 `ctx.hook` 干预的是框架内部更细的流程节点 —— 消息处理、指令执行与各模块的启停, 并且可以**取消**后续动作。

- `register(name: HookName, handler: (data) => void | { cancel: true }): () => void`: 注册某 hook 的处理器, 返回注销函数

```js
export default {
	enable(ctx) {
		// 例: 一个简易的"冷却" —— 同一会话 10 秒内的消息一律不处理
		const last = new Map();
		ctx.hook.register("before.message.handle", (msg) => {
			const now = Date.now();
			const prev = last.get(msg.session.id) ?? 0;
			if (now - prev < 10_000) return { cancel: true };
			last.set(msg.session.id, now);
		});

		// 例: 拦截某个指令的执行
		// 注意: command.name 可能是别名数组, 判名用 includes, 不要写 === "dangerous"
		ctx.hook.register("before.command.handle", ({ message, command, args }) => {
			const name = Array.isArray(command.name) ? command.name : [command.name];
			if (name.includes("dangerous")) return { cancel: true };
		});
	}
};
```

可用的 hook 点:

| Hook 名 | 类别 | 触发时机 | 载体参数 | 取消后的后果 |
| --- | --- | --- | --- | --- |
| `before.bot.enable` | before | `Bot` 启动之前 | `Bot` 实例 | 跳过该 Bot 的启动 |
| `before.plugin.enable` | before | 插件启用之前 | `Plugin` 实例 | 跳过该插件的启用 |
| `before.service.enable` | before | 服务插件启用之前 | `Service` 实例 | 跳过该服务插件的启用 |
| `before.message.handle` | before | 消息处理之前 | `Message` 对象 | 整条消息不再处理: 不匹配指令、不触发任何插件的消息回调 |
| `before.command.handle` | before | 指令处理之前 | `{ message, command, args }` | 不执行该指令的处理函数 |
| `before.action.send` | before | 任意 Action 转发给适配器之前 | `{ action, bot, adapter, extra }` | 该 Action 不再转发, 调用方收到 `code: "HOOK_CANCELED"` 的失败响应 |
| `after.action.send` | after | 适配器已返回响应之后 | `{ action, adapter, bot, response, extra }` | 无(通知类, 忽略返回值) |

约定:

- **取消是显式意图**: 只有明确返回 `{ cancel: true }` 才取消; 返回 `undefined` 或其他值一律放行;
- **顺序执行**: 同一 hook 的处理器按注册顺序调用; 前一个取消后, 后面的处理器**不会再被调用**;
- **错误隔离**: 处理器抛错时按放行处理并记录日志 —— 不能让一个出错的埋点使主流程无声中断;
- 处理器随上下文释放自动注销(卸载、初始化失败都会触发), 不必自己在 `disable` 里注销;

### 两类钩子: before 与 after

钩子按埋点位置分两类, 这不是命名习惯, 而是**类型上的区分**(`BeforeHooks` / `AfterHooks`):

- **before 类**: 事情还没发生, 可以拦住。处理器返回 `{ cancel: true }` 生效;
- **after 类**: 事情已经发生。处理器签名为 `AfterHookHandler` —— 返回值是 `void`, 所以
  **类型上就写不出** `{ cancel: true }`。即使绕过类型写了, 运行时也会忽略;

**after 类全部处理器都会被调用**是有意为之: 否则“能不能收到通知”会取决于注册顺序,
排起来极难。

```js
// 例: 统计自己发出去了多少条
ctx.hook.register("after.action.send", ({ action, adapter, response }) => {
	if (action.type === "message.send" && response.success) {
		ctx.logger.log(`[${adapter}] 发出 ${response.id}`);
	}
});
```

还有一点要知道: 适配器**抛错**或 `before.action.send` **取消**时, 这个钩子都**不会**触发
—— 前者意味着“到底发没发出去”未知, 后者说明动作根本没发生。依赖它做对账时要把
这种情况算在“未确认”里。

> `before.core.init` 未出现在列表: 只在核心初始化时会被分发, 而服务插件的生命周期短于核心, 所以永远不会被触发

## 事件处理

### event对象

**仅服务插件可用**。`ctx.message` 是"收到消息后做点什么", 而 `ctx.event` 干预的是**事件传播本身**: 适配器派发的事件在进入 Bot 的处理链之前, 先过一遍全部已启用服务插件的过滤器。

- `filter(predicate: (event: BotEvents, bot: Bot, meta: BotEventMeta) => boolean): void`: 注册事件过滤器, 返回 `false` 表示拦截该事件
- `observe(handler: (event: BotEvents, bot: Bot, meta: BotEventMeta, accepted: boolean) => unknown, options?: { includeFiltered?: boolean }): void`: 注册事件观察回调, 返回值不被等待

```js
export default {
	enable(ctx) {
		// 只放行消息事件, 其他事件一律拦住
		ctx.event.filter((event, bot) => event.type === "message.create");

		// 观察通过过滤的事件(包括 EntityFactory 不认识的裸事件)
		ctx.event.observe((event, bot) => {
			ctx.logger.log(`[${bot.id}] ${event.type}`);
		});

		// 连被拦下的事件一起看: 第四个参数 accepted 区分两种情况
		ctx.event.observe((event, bot, meta, accepted) => {
			ctx.logger.log(`[${accepted ? "放行" : "拦截"}] ${meta.adapter} ${event.type}`);
		}, { includeFiltered: true });
	}
};
```

约定:

- **AND 语义**: 遍历全部过滤器, 任一返回 `false` 就丢掉该事件;
- 第二个参数是**收到事件的 `Bot` 实例**(不是 `ctx.bots` 那样的只读快照), 便于做“只在某些 Bot 上放行”的判断 —— 它只应被当作判断依据(`id` / `name` 等), 不要拿它去操作 Bot;
- 第三个参数是**事件来源元数据** `{ adapter, bot }`: `adapter` 是派发该事件的适配器插件 id。多个适配器可能共用同一个 `event.platform`(例如 QQBot 与 OneBot11 都是 `qq`), 需要区分"是哪个适配器收到的"时只能看这里; 不想用时可以省去该参数;
- **过滤器抛错时按放行处理**并记录日志 —— 拦截是显式意图, 不能让一个出错的过滤器使事件无声消失;
- `observe` 不参与拦截, 只观察, 能拿到 `EntityFactory` 不认识、不会被任何处理链消费的事件;
- **默认只观察最终会进入处理链的事件**。加了 `{ includeFiltered: true }` 后, 被拦下的事件也会回调, 此时第四个参数 `accepted` 为 `false`。这个能力用于"拦截与计数需要同时发生"的场景 —— 注意你自己的 `filter` 一旦返回 `false`, 同一条事件就**不会**再进入你自己的普通 `observe`;
- 过滤器与观察回调都注册在服务插件上, 卸载时自动清空, 只对**已启用**的服务插件生效;
- 回调里的期约不被等待, 只吞掉 `rejection`, 避免未处理的拒绝。

## 持久化存储

四种存储的用法与普通上下文一致, 差别只在**落盘**那三种的根目录都落在服务插件自己的数据目录 `data/services/<插件id>/`。

### kv对象

自动序列化/反序列化 JSON 的简易键值存储, 需先 `ctx.kv.init()`。方法见[普通上下文的 `kv` 对象](./normal.md#kv对象)。

### memory对象

跨重载的内存暂存 —— 服务插件最常用它: 别的服务/插件通过 `ctx.service.<id>` 注册进来的数据只会注册一次, 而本服务随时可能被停用再启用(模块被重建, 见[无缓存重载](../loader.md)), 重新启用后没人会再注册一遍。把那份数据同时写进 `ctx.memory`, `enable` 时先读回来重建索引就行。

方法、值规则(副本语义、拒绝函数与循环引用)与生命周期见[普通上下文的 `memory` 对象](./normal.md#memory对象); 服务插件的桶活到进程结束。

要注意它和普通模块级变量的**唯一**差别就是"扛得过重载": 同一个插件里的模块级 `let` 在停用后即失效, 而桶里的值还在。

典型场景是服务插件留住其他插件注册进来的数据 —— 对方只会调一次, 而服务随时可能被重启:

```ts
// help 服务: 别的插件 ctx.service.help?.set("/hello", "Hello World!") 一次就完事
export default {
	enable(ctx: ServiceContext) {
		// 上一轮注册进来的词条还在桶里, 重建索引即可, 不必等对方再注册一遍
		const replies = new Map<string, string>(ctx.memory.entries() as [string, string][]);

		ctx.exports = {
			set: (command: string, text: string) => {
				replies.set(command, text);
				ctx.memory.set(command, text);
			},
			get: (command: string) => replies.get(command),
		};
	},
} as ServiceModule;
```

### fs对象

插件数据目录(可读写)的文件读写。方法见[普通上下文的 `fs` 对象](./normal.md#fs对象)。

### assets对象

插件源码 `assets/` 目录的只读文件系统, 供读取自带的模板/资源。方法见[普通上下文的 `assets` 对象](./normal.md#assets对象)。


## 定时任务

### cron对象

用法与普通插件上下文一样, 请见[普通上下文的 `cron` 对象](./normal.md#cron对象)

## 其他

### logger对象

框架统一日志对象, 支持输出到控制台/文件/WebUI, 方法见[普通上下文的 `logger` 对象](./normal.md#logger对象)。

### config对象

插件配置的**只读**视图, 方法与约定见[普通上下文的 `config` 对象](./normal.md#config对象)。

与普通插件唯一的差别是配置值是**全局**的: 写在 `configs/services/<插件id>.json`, 不按 Bot 隔离(普通插件写在各自 Bot 目录下)。

### paths对象

插件相关路径

- `paths.plugin`: 插件代码根目录
- `paths.data`: 插件数据根目录, 即 `data/services/<插件id>/`(`fs` 与 `kv` 的根)

### 插件间导入导出(exports/require)

用于插件间互相协作，服务插件的导入导出与普通上下文略有不同:

- 服务插件仅可见其他服务插件的导出，无法获取普通 Bot 插件的导出

- 服务插件只能通过 `ctx.service.xx` / `ctx.require("xx")` 获取其他服务插件的导出

> 服务插件的导入导出实际上也是在 `PluginExports` 上操作

导出:

- `ctx.exports = value`: 以**本插件 id** 为键导出; 其他上下文用 `ctx.service[<本插件id>]` 或 `ctx.require("<本插件id>")` 取用, 语义与普通上下文的 `exports` 一致
- `ctx.provide(key: string, service: unknown)`: 在任意键名下再暴露一份, `key` 不必是插件 id, 比如 `"permission"` / `"filter"`

导入:

- `ctx.require<T = any>(id: string): T`: 导入指定插件的导出, 泛型用于标注导出类型，导入可见性仅在服务插件中

- `ctx.service[key]: unknown`: 获取其他插件的导出，实际上是`require`的糖，该方法找不到导出值时不会报错，而是静默返回undefined

> 如果需要其他服务的导出，仍需要在清单声明

```js
// 服务插件 a
export default {
	enable(ctx) {
		ctx.provide("hello", {
			world: () => `Hello world!`
		})
	}
};
```

```js
// 另一个服务插件(或任意 Bot 的插件)
const hello = ctx.service.hello as { world: () => string } | void;
ctx.logger.log(hello?.world());
```

依赖关系仍然写在清单的 `dependencies` 里: 依赖先于本插件加载, 存在依赖环或依赖缺失时本插件拒绝加载。与普通上下文一样, **不要缓存 `require` 的返回值** —— 目标插件卸载后导出即被释放。

### 适配器逃生舱(adapterEscape/onPlatformEvent)

服务插件也可以消费适配器发布的逃生舱能力(语义见[逃生舱](../adapter.md#逃生舱))。与普通上下文的差别只在**跨Bot**:

- `ctx.adapterEscape<T>(botId, adapterId)`: 取指定 Bot 上该适配器发布的导出, Bot 未注册/未发布时为 `null`
- `ctx.onPlatformEvent(adapterId, handler)`: 订阅该适配器派发的平台原生事件; 订阅是全局的, **任何 Bot** 上该适配器派发的事件都会回调, 用 `meta.bot` 区分来源

与 `ctx.event.observe` 能拿到 `Bot` 实例不同, 逃生舱取用只交出发布值本身, 不会经这条路漏出 Bot 或它的插件管理器。

约定与普通上下文一致: 不写死 `dependencies`, 不缓存取用结果, 取不到时(`null`/收不到流)应能降级; 订阅由框架持有, 适配器重载后自动恢复收流。

```ts
// 服务插件: 收到某适配器在任何 Bot 上的原生事件, 反查该 Bot 的导出做处理
export default {
	enable(ctx) {
		ctx.onPlatformEvent("my-adapter", (event, meta) => {
			const adapter = ctx.adapterEscape<{ handle(raw: unknown): void }>(meta.bot, meta.adapter);
			adapter?.handle(event);
		})
	}
};
```

## 不提供的能力

服务插件不属于任何 Bot, 也不掌管框架的生命周期, 因此以下能力**不存在**(不是"未文档化", 是拿不到):

- Bot 维度: `ctx.action`、当前 Bot 视图 —— 拿到的 `Message` 已经绑定了它的 Bot;
- 框架生命周期: `Core.init` / `close` / `settings` / `internalDB`;
- 服务插件启停: `ServiceHost.load` / `unload` / `setEnabled` / `scan`;
- 统计采集: `record` / `flush` / `close`;
- WebUI 服务器生命周期: `start` / `relisten` / `updateSecurity` / `close`(注册自己的端点与页面**是**开放的, 见 [`ctx.webui`](#webui对象));
- 数据管理器的建表与连接句柄: `init` / `db`。

## 绝对不应触碰的禁忌

以下方法由框架调用, 插件不应直接使用:

### filterEvent方法

该方法用于框架向服务插件分发事件过滤器, 由事件派发链调用。

### observeEvent方法

该方法用于框架向服务插件分发事件观察回调, 由事件派发链调用。

### handleMessage方法

该方法用于框架向服务插件分发消息。

### handlePlatformEvent方法

该方法用于框架向服务插件分发平台原生事件(逃生舱), 由事件派发链调用; 插件要收事件请走 `ctx.onPlatformEvent`。

### dispose方法

该方法会销毁上下文, 仅在 `disable` 执行完后由框架主动调用, 你不应调用该方法。
