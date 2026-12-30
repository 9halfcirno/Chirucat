# 插件普通上下文

该上下文为基本上下文, 其他类型上下文均继承自该上下文, 该上下文提供了插件最基本的功能, 其他类型上下文在此基础上扩展了更多功能

该上下文提供了以下能力

- [信息获取](#信息获取)
  - [Bot信息](#bot对象)
  - [配置](#config对象)
  - [用户信息](#user对象)
  - [会话信息](#session对象)
- [消息处理](#消息处理)
  - [普通回调](#message对象)
  - [指令回调](#command对象)
- [交互处理](#交互处理)
  - [交互回调](#interaction对象)
- [持久化存储](#持久化存储)
  - [KV存储](#kv对象)
  - [Memory存储](#memory对象)
  - [文件系统存储](#fs对象)
    - [只读FS对象](#只读fs对象)
  - [插件资源访问](#assets对象)
- [定时任务](#定时任务)
  - [cron对象](#cron对象)
- [其他](#其他)
  - [日志记录](#logger对象)
  - [动作发送](#action方法)
  - [插件间导入导出](#插件间导入导出exportsrequire)
  - [适配器逃生舱](#适配器逃生舱escapeadapterescapeonplatformevent)
- [禁忌!!除非你知道你在做什么](#绝对不应触碰的禁忌)

## 信息获取

### bot对象

该对象非Bot实例, 仅作为数据提供使用

该对象拥有以下字段

- `id`: Bot标识符
- `name`: Bot显示的名字

### config对象

该对象用于读取插件配置, 这是一个**只读**视图。

配置的控件与默认值来自清单里的 `config` 定义文件; 配置值由用户在 WebUI 中修改。

- `get<T = unknown>(key: string, fallback?: T): T`: 取配置项, 支持点号路径与数组下标(`"offset"` / `"pro-group.extra"` / `"groups.0.id"`), 未配置时返回 `fallback`
- `has(key: string): boolean`: 该配置项是否有值
- `all(): object`: 一份配置值副本
- `watch(handler: (key, value, oldValue) => void): () => void`: 监听配置变更, 返回取消监听的函数

约定:

- 配置值与 WebUI 共享同一份实例, 每次 `get` 读到的都是最新值, **不要缓存返回值**
- `watch` 只在配置经 WebUI/API 程序化更新时触发(载入配置不算变更); 一次更新里每个发生变化的配置项调用一次, `key` 为配置项路径(`"offset"` / `"pro-group.extra"`), 表格的行改动只报表格自身的路径。手工编辑值文件**不会**触发 —— 配置值文件不做文件监听, 需重启插件或重新载入配置才生效
- 监听随上下文释放自动注销; 回调里抛错不影响其它监听器, 也不会中断保存
- 插件自己的可变状态请使用 `kv` / `fs`; 配置属于用户, 插件侧不提供写入接口
- 未在清单里声明 `config` 的插件, `config` 为空配置(`get` 返回 `fallback`、`has` 为 `false`、`all` 为 `{}`), 无需判空

### user对象

该对象用于查询用户的信息

该对象拥有以下方法:

- `get(platform: string, id: string): string | null`: 通过平台名与用户平台id获取用户对应的框架账号id
- `query(accountId: string): UserPlatformInfo | null`: 通过用户框架id查询对应平台信息
- `getUnion(accountId: string): string | null`: 通过用户框架id查询对应跨平台id

三方法在查询不到已有信息时会返回null

```ts
type UserPlatformInfo = {
	id: string; // 用户平台id
	platform: string; //该uuid所属平台
}
```

### session对象

该对象用于查询会话的信息

- `get(platform: string, type: SessionType, id: string): string | null`: 通过平台名, 会话类型与会话平台id获取会话对应的框架会话id
- `query(sessionId: string): { platform: string, type: SessionType,id: string } | null`: 通过会话框架id查询对应平台信息

两方法在查询不到已有信息时会返回null

```ts
type SessionType = "private" | "group" | "channel"
type SessionPlatformInfo = {
	platform: string; // 会话所属平台
	type: SessionType; // 会话类型
	id: string; // 会话平台id
}
```

## 消息处理

### message对象

该对象用于注册消息回调, 插件可以通过该对象注册不同类型的消息回调函数, 以便在特定条件下触发相应的处理逻辑。

该对象有以下方法:

| 方法 | 第一参数 | 描述 |
| --- | --- | --- |
| `all`| 消息处理函数 | 注册一个全量消息回调, 该回调会在接收到任何消息时触发, 适用于需要处理所有消息的插件。 |
| `prefix` | 消息前缀(string) | 注册一个以指定前缀开头的消息回调, 该回调会在接收到以指定前缀开头的消息时触发 |
| `suffix` | 消息后缀(string) | 注册一个以指定后缀结尾的消息回调, 该回调会在接收到以指定后缀结尾的消息时触发 |
| `includes` | 消息包含(string) | 注册一个包含指定字符串的消息回调, 该回调会在接收到包含指定字符串的消息时触发 |
| `exact` | 消息完全匹配(string) | 注册一个完全匹配指定字符串的消息回调, 该回调会在接收到完全匹配指定字符串的消息时触发 |
| `regex` | 正则表达式(RegExp) | 注册一个匹配指定正则表达式的消息回调, 如果使用`g`/`y`标识, 请手动重置`lastIndex`, 该回调会在接收到匹配指定正则表达式的消息时触发 |
| `match` | 消息断言函数(返回boolean) | 注册一个自定义消息匹配回调, 该回调会在接收到任何消息时触发, 并将消息传入回调函数, 回调函数返回true则触发该回调, 返回false则不触发 |

除`all`方法外, 其他方法的第二个参数均为消息处理函数

需要动态调整消息匹配的可以调用返回的注销函数

消息处理函数: `(msg: Message) => void` ([Message指路](../../objects/message.md))

### command对象

该对象用于注册指令回调, 插件可以通过该对象注册框架级指令处理

该对象有以下方法:

- `register(command: string | string[], handler: (msg: Message | null, args: (string | number)[]) => void, options?: { permission?: number; parse?: { number?: boolean; string?: boolean } }): Command`: 注册一个指令回调, 当指令触发时, 会触发该回调函数, 并将指令参数传入回调函数, 指令名支持携带空格

> [!NOTICE]
> 指令名应当是裸指令, 如`"help"`, `"菜单"`, 而不是`"/help"`等, 框架会自动匹配指令前缀

- `unregister(command: Command)`: 注销一个指令回调, 传入`register`方法的返回值即可; 别名注册的指令会连同每一条别名索引一起清掉

- `exec: (message: Message | string, args?: (string | number)[])`: 触发一个指令
  - 若第一个参数为string, 则将第二个参数作为指令参数传入, 同时目标指令回调的第一个参数会为null
  - 若第一个参数为Message, 则忽略第二个参数, 解析Message对象

  > string 入参**不带**指令前缀(`exec("help")` 而不是 `exec("/help")`); 前缀只在 Message 入参时才被剥掉。

指令回调函数: `(msg: Message | null, args: (string | number)[])` ([Message指路](../../objects/message.md), [Command指路](../../objects/command.md))

#### 指令别名

`register` 的 `command` 参数传数组即为该指令设置别名, 数组第一项为主指令名:

```js
export default {
	enable(ctx) {
		// 主名 help, 别名 h 与 帮助; 三个名字触发的是同一个回调
		ctx.command.register(["help", "h", "帮助"], (msg) => msg?.reply("帮助:"));
	}
};
```

约定:

- 每个名字都会建一条独立的索引, 但共享同一个 `handler` —— 无论从主名还是别名触发, 回调都**只执行一次**, 不会因为注册了多个名字而重复触发;
- 命中的是哪个名字, `exec` 就返回哪个名字(`ctx.command.exec("h")` 返回 `"h"`, 不是 `"help"`); 统计里的指令名也按命中名记录;
- 多个指令名同时命中时仍取**最长的**那个名字, 别名与主名一视同仁;
- 数组里重复的名字只建一条索引, 空字符串会被忽略; 名字全为空时 `register` 不生效并记一条警告;
- 不同指令可以共用同一个名字(包括别名), 触发时这些指令的 handler 按注册顺序全部执行 —— 这是既有语义, 别名不会改变它。

> [!NOTICE]
> 注册后**不要修改 `command.name`**。指令表按注册那一刻的名字建索引, 对象上的 `name` 与索引并不联动。要改名就 `unregister` 之后用新名字重新 `register`。

#### 参数解析

指令名之后的文本由框架切分为参数。默认会**把数字字面量转成 number**, 需要原样拿到参数字符串时用 `options.parse` 关掉:

```js
export default {
	enable(ctx) {
		// 验证码、带前导零的编号这类参数不能被转成数字
		ctx.command.register("code", (msg, args) => {
			const [code] = args; // "007", 而不是 7
		}, { parse: { number: false } });
	}
};
```

可选项:

- `number` (默认 `true`): 设为 `false` 后全部参数保留为 `string`, 插件不必再自己做 `String()` / 补零;
- `string` (默认 `true`): 控制引号成组与 `\` 转义; 设为 `false` 则引号与反斜杠原样保留, 参数按空白硬切。

约定:

- `parse` 是**每条指令**的配置, 同名指令各按自己的配置解析, 互不影响;
- 显式传参(`exec(name, args)`)不经过解析, `parse` 对它不生效;
- 参数起点由框架按**实际命中的名字长度**计算, 所以别名长短不一时也能正确跳过指令名, 不需要也不允许自己指定;
- 回调参数类型仍是 `(string | number)[]`; 设了 `number: false` 之后可以确定全是 `string`。

## 交互处理

### interaction对象

该对象用于注册交互回调, 会在用户点击消息上的交互组件(按钮)时触发。组织风格与`message`对象一致, 但路由键不是消息文本, 而是按钮的**组件id**与**回传值**(`data`)——这两者由发送按钮的插件自己定义, 发送与接收在同一插件内约定即可

该对象有以下方法:

| 方法 | 第一参数 | 描述 |
| --- | --- | --- |
| `on` | 组件id(string) | 注册一个精确组件id回调, 被点击按钮的组件id与之相等时触发 |
| `prefix` | 前缀(string) | 注册一个按回传值前缀匹配的回调, 回传值为`前缀 + 任意后缀`时触发, 适用于组件id不变、参数拼在`data`里的场景 |
| `includes` | 字符串(string) | 注册一个回传值包含指定字符串的回调 |
| `regex` | 正则表达式(RegExp) | 注册一个回传值匹配指定正则的回调, 如果使用`g`/`y`标识, 请手动重置`lastIndex` |
| `match` | 断言函数(返回boolean) | 注册一个自定义断言回调, 回调收到`Interaction`对象, 返回`true`则触发 |
| `all` | 处理函数 | 注册一个全量交互回调, 任何交互(包括跳转型以外的一切按钮点击)都会触发 |

除`all`方法外, 其他方法的第二个参数均为交互处理函数

交互处理函数: `(i: Interaction) => void` ([Interaction指路](../../objects/interaction.md))

```ts
export default {
	enable(ctx) {
		// 精确组件id
		ctx.interaction.on("vote-yes", async (i) => {
			await i.reply("投好了");
		});

		// 前缀路由: data = "vote:" + 选项id
		ctx.interaction.prefix("vote:", (i) => {
			const option = i.data.slice("vote:".length);
		});
	}
};
```

> [!NOTICE]
> 回调里可以再发带按钮的消息(`i.reply("...", { buttons })`), 形成"按钮 → 回复 → 按钮"的多级交互; 但注意部分平台(QQ)的按钮必须挂在markdown文本消息上, 富媒体消息挂不了

约定:

- **ACK通常不需要手动调用**: 平台有时限的(如QQ 3秒)由适配器兜底自动ACK成功态, 插件不会因为没调`ack`而让用户端loading; 需要表达失败态或提示文案时才显式调`i.ack({ status, text })`, 重复调用无副作用
- 回传值可能迟到、重复、过期(部分平台凭证限时/一次性), 涉及写操作的回调请自行做幂等判断
- 回传值容量各平台差异极大(Telegram仅64字节), `data`里放短id或引用, 真实状态存`ctx.kv`/`ctx.memory`
- 仅跳转型按钮(url按钮)不产生交互回调; 不支持按钮回调的平台(如OneBot11)上发送的按钮只会被丢弃, 相关回调永远不触发, 插件应能接受"注册了但没触发"的正常状态

## 持久化存储

该上下文提供了三种数据存储方式: KV存储、内存暂存和文件存储, 插件可以根据需要选择合适的存储方式来保存和读取数据。

### kv对象

该存储方式自动序列化/反序列化JSON对象, 因此可以当作数据Only的简易Map对象

下列方法均为同步方法

- `init(options?: KVInitOptions)`: 初始化kv存储, 需显式调用
- `get<T>(key: string, defaultValue?: T): T`: 获取指定键的值, 如果键不存在则返回默认值
- `set(key: string, value: any)`: 设置指定键的值
- `setMany(entries: Iterable<readonly [string, unknown]>): void`: 批量设置值, 在同时写大量值时性能更优
- `delete(key: string)`: 删除指定键的值
- `has(key: string): boolean`: 检查指定键是否存在
- `clear()`: 清空所有键值对
- `clearPrefix(prefix: string)`: 删除指定前缀的键值对
- `keys(): string[]`: 获取所有键, 返回一个数组
- `entries(): [string, any][]`: 获取所有键值对, 返回一个二维数组, 每个元素为一个键值对数组
- `list<T>(prefix?: string, options?: KVListOptions): [string, T][]`
- `count(prefix?: string): number`: 获取指定前缀下的键值对数量
- `tx<T>(fn: () => T): T`: 在单次事务内指定函数, fn抛错则回滚, fn必须是同步函数, 否则better-sqlite3会在异步执行完前落盘

```ts
type KVListOptions = {
  limit?: number;  // 每次获取的极限条数
  offset?: number; // 获取偏移量
}

interface KVInitOptions {
	wal?: boolean;          // 是否启用WAL, 默认为true 
	synchronous?: "off" | "normal" | "full" | "extra";
	busyTimeout?: number;
	prepareCache?: boolean; // 是否使用预编译的SQL语句, 默认true
}
```

### memory对象

跨**重载**的内存暂存: 值持久化存放在宿主里, 不会随本插件的一次停用再启用而清空。

插件模块在每次启动时都会重新编译执行(见[无缓存重载](../loader.md)), 模块级变量因此撑不过一次重载。`memory` 就是这类数据的落点: 桶由宿主持有, 插件换几轮上下文拿到的还是同一只。

下列方法均为同步方法

- `get<T>(key: string, defaultValue?: T): T | undefined`: 读取暂存值
- `set(key: string, value: unknown)`: 写入暂存值
- `has(key: string): boolean` / `delete(key: string): boolean`
- `keys(): string[]` / `entries(): [string, unknown][]` / `size(): number`


存进去和取出来的都是**副本**, 插件手里的对象与暂存值互不影响。因此值只能是可复制的数据:

- 函数、Symbol、循环引用在 `set` 时直接抛 `StateError`(静默丢键比报错难查得多);
- 类实例会被剥成普通对象, 原型与方法丢失;
- `Date` / `Map` / `Set` 原样取回。

**与 `kv` 的分界只看一件事: 重启之后还有人把它写回来吗?** 只有插件代码在 `enable` 里注册的(对方不会重来第二次), 用 `memory` —— 进程重启后插件本来就会重新注册一遍; WebUI 手工加的、指令加的那些没人负责补写, 必须用 `kv` 落盘。

生命周期: 服务插件的桶活到进程结束, Bot 插件的桶活到该 Bot 实例销毁。停用再启用、扫描重建实体都不清空, 只有插件目录从磁盘上消失时随之丢弃。

### fs对象

该存储方式提供了简易的文件系统读写, 以存放大数据

下列方法均为异步方法, 返回`void`的方法返回类型已省略

- `read(file: string, encoding?: string): Promise<string | Buffer>`: 读取文件. 没传encoding就返回Buffer

- `write(file: string, data: string | NodeJS.ArrayBufferView)`: 向指定文件写入数据

- `append(file: string, data: string | NodeJS.ArrayBufferView)`: 向指定文件末尾追加数据

- `exists(file: string): Promise<boolean>`: 判断指定路径上的文件是否存在

- `list(dir: string): Promise<string[]>`: 列出指定目录的所有文件/目录

- `remove(file: string, option: RmOptions)`: 删除指定文件

- `rename(file: string, newName: string)`: 重命名指定文件

- `mkdir(file: string, option: MakeDirectoryOptions)`: 创建指定目录

- `copy(from: string, to: string)`: 复制指定文件

- `stat(file: string): Promise<fs.Stats>`: 获取指定文件的属性


`fs` 的所有路径均基于插件私有存储目录(可读写)

#### 只读FS对象

如果FS API为只读, 则将只能调用以下api: `read`, `list`, `exists`, `stat`

### assets对象

指向插件源码的 assets/ 目录的只读 FS，供插件读取自身携带的资源/模板等数据

提供与 `fs` 相同的读取类方法, 为[**只读FS对象**](#只读fs对象)

所有路径均基于插件代码的 assets/ 目录

> 在之前的版本中，框架提供的是 `ctx.plugin` API，其根目录在插件源码目录下，可以直接读取插件源码，但由于其命名不优雅，且无必要读取插件自己的源码，已经被 `ctx.assets` 对象取代

## 定时任务

### cron对象

该对象用于注册周期或一次性任务, 由框架的 Cron 调度器统一托管。

- `schedule(expression: string | Date, handler: () => void, options?: CronOptions): CronJob`: 注册一个任务, 返回任务句柄
- `jobs(): CronJob[]`: 列出**本上下文**注册的任务

`expression` 用 croner 的表达式语法, 支持 5 / 6 / 7 段(含秒时第 0 段为秒, 7 段时第 6 段为年)。常用写法:

- `"* * * * *"`: 每分钟一次
- `"0 */5 * * * *"`: 每 5 分钟一次
- `"0 0 9 * * *"`: 每天 9:00
- `"@daily"` / `"@hourly"` 等别名同样可用
- 传入 `Date` 则该任务只在对应时刻执行一次; 时刻已经过去时不会执行(不补跑)

```ts
interface PluginCronAPI {
	schedule(expression: string | Date, handler: () => void, options?: CronOptions): CronJob
	jobs(): CronJob[]
}

interface CronJob {
	name: string                          // 任务名, 全局唯一
	pause(): void                         // 暂停触发: 定时器仍在, 到点会被跳过
	resume(): void                        // 恢复触发
	stop(): void                          // 停止并出表, 之后同名任务可重新注册
	trigger(): Promise<void>              // 立即手动触发一次
	nextRun(): Date | null                // 下次运行时刻; 已停止或没有下次时为 null
	isBusy(): boolean                     // handler 当前是否仍在执行
	isStopped(): boolean                  // 是否已停止
}
```

示例:

```ts
export default {
	enable(ctx) {
		ctx.cron.schedule("0 */10 * * * *", () => {
			ctx.logger.log("每 10 分钟执行一次")
		}, { name: "myPLugin-heartbeat" })

		// 一次性任务: 10 分钟后执行
		ctx.cron.schedule(new Date(Date.now() + 600_000), () => {
			ctx.logger.log("一次性任务")
		}, { name: "myPlugin-remind" })
	}
}
```

`options` 为 croner 的 `CronOptions`, 框架会在其基础上强制补上 `name` 与统一的错误出口。常用字段:

```ts
type CronOptions = {
	name?: string          // 任务名; 缺省时框架生成 8 位随机名
	protect?: boolean      // 默认 true: 上一次还在跑时跳过本次, 不并发
	paused?: boolean       // 默认 false: 是否创建后先暂停
	maxRuns?: number       // 最多执行次数; 用尽后不再触发(名字仍被占用, 需 stop() 才释放)
	startAt?: Date | string
	stopAt?: Date | string
	timezone?: string      // 如 "Asia/Shanghai", 缺省为服务器本地时区
}
```

约定:

- **任务名全局唯一**: 普通插件与服务插件共用同一个调度器, 固定 `name` 时建议带上自己的插件 id, 否则重名会直接抛异常
- 未传 `name` 时框架生成随机名, 但此时无法预测名称, 需要后续操作句柄请显式指定
- `protect` 默认为 `true`: 当一次执行还没结束、下一次已到点时, 本次会被**跳过**(不排队)。任务执行时间可能超过周期时, 请自行调小周期或显式关闭 `protect`
- handler 抛出的异常由框架统一记录到日志, **不会中断后续调度**, 也不会让进程崩溃
- handler 支持返回 Promise, 框架会等它完成(因此 `isBusy()` 与并发保护才有效)
- 表达式非法、`name` 重复或 Core 已关闭时, `schedule` 直接抛异常, 建议在 `enable` 中注册以便失败时被发现
- 任务随上下文释放自动停止: 插件卸载 / 初始化失败 / 从注册表移除时, 框架停止本上下文的全部任务, 并最多等待 5 秒让运行中的 handler 收尾(超时只记警告, 不阻断卸载)
- **不要缓存 `CronJob`**: 上下文释放后句柄失效, 重新启用插件会得到新的任务实例
- 不要在 handler 里依赖已释放的资源: 卸载期间任务可能仍在跑最后一段, 此时 `ctx.kv` / `ctx.fs` 等已关闭
- 不要在单次调度任务中运行耗时代码, 避免阻塞事件循环和资源冲突

## 其他

### logger对象

该对象为框架统一使用的日志对象, 支持输出到控制台/文件/WebUI, 推荐使用该对象打印日志而不是`console`, 拥有以下方法

- `log`: 打印一条普通信息
- `warn`: 打印一条警告信息
- `error`: 打印一条错误信息
- `debug`: 打印一条调试信息

### action方法

该方法用于向适配器发送一个动作, 不过更推荐`entity.action`及其子类封装

用法: 
```ts
// entity对象来自注册的回调的参数
// action对象为具体动作信息
await ctx.action(entity, action)
```

### 插件间导入导出(exports/require)

插件可以通过 `ctx.exports` 对外暴露一组接口, 供依赖它的插件通过 `ctx.require` 导入。

导出:

- `ctx.exports = value`: 发布本插件的导出, 通常在 `enable` 中同步设置
- `ctx.exports`: 读取本插件当前的导出

导入:

- `ctx.require<T = any>(pluginId: string): T`: 导入指定插件的导出, 泛型用于标注导出类型，导入的可见性仅在Bot插件内，如果需要服务插件提供的功能通过`ctx.service`访问

- `ctx.service[key]: unknown`: 获取服务插件的导出，该方法不会报错，不需要在清单中声明就可以用，没有目标就静默返回undefined

> 一般服务插件加载先于普通插件，所以只要用户启用了服务就可以获取到导出

约定:

- 被导入的插件必须在 manifest 的 `dependencies` 中声明, 框架加载时会先加载依赖, 因此依赖的导出在 `enable` 中即可用
- 目标插件没有导出时(未加载/未导出/已卸载) `require` 会抛出 `StateError`, 错误信息会列出当前可导入的插件
- `require` 每次调用都实时查询, **不要缓存返回值**: 目标插件卸载后其导出即被释放, 缓存下来的只是一份失效引用
- 导出随上下文生命周期释放: 插件卸载、初始化失败、从注册表移除时都会被释放, 不会残留在框架里

示例:

```ts
// 被依赖的插件 provider
export default {
	enable(ctx) {
		ctx.exports = {
			hello: () => "hi"
		}
	}
}
```

```ts
// 依赖方 consumer, manifest: { "dependencies": { "provider": "any" } }
export default {
	enable(ctx) {
		const provider = ctx.require<{ hello: () => string }>("provider")
		ctx.logger.log(provider.hello())
	}
}
```

### 适配器逃生舱(escape/adapterEscape/onPlatformEvent)

适配器会发布平台专属的能力与事件(发布侧见[适配器上下文](./adapter.md#逃生舱发布escape)), 本上下文提供三个取用入口:

- `entity.escape<T>()`: 取**事件来源**适配器发布的导出, 未发布时为 `null`。按 `meta.adapter` 定位, 不需要在清单里声明适配器
- `ctx.adapterEscape<T>(adapterId)`: 手头没有实体时(例如在下面的原生事件回调里)按适配器id取用, 未发布时为 `null`
- `ctx.onPlatformEvent(adapterId, handler)`: 订阅该适配器派发的平台原生事件。`handler(event, meta)` 收到的是适配器原样转发的平台包, 框架不解析其形状; 返回值不被等待, 抛错只记日志

约定:

- 逃生舱是**软耦合**能力: 不要为它在 `dependencies` 里写死适配器, 取不到(`null`/收不到流)是正常状态, 消费者应能降级运行
- 与 `require` 一样**不要缓存取用结果**: 适配器卸载后其导出即被释放; 订阅由框架持有, 适配器重载后自动恢复收流, 无需重新订阅
- 对适配器id调用 `ctx.require` 会抛出 `StateError` 并指向逃生舱入口

示例:

```ts
export default {
	enable(ctx) {
		// 订阅原生事件, 顺路反查来源适配器的导出
		ctx.onPlatformEvent("my-adapter", (event, meta) => {
			const adapter = ctx.adapterEscape<{ handle(raw: unknown): void }>(meta.adapter)
			adapter?.handle(event)
		})
	}
}
```

## 绝对不应触碰的禁忌

### handleMessage方法

该方法用于框架向插件分发消息

### handlePlatformEvent方法

该方法用于框架向插件分发平台原生事件(逃生舱), 由事件派发链调用; 插件要收事件请走 `ctx.onPlatformEvent`

### dispose方法

该方法会销毁上下文, 仅在disable执行完后由框架主动调用, 你不应调用该方法