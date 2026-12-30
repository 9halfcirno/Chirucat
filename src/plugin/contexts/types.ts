import type { MakeDirectoryOptions, RmOptions, Stats } from "node:fs";
import type { Bot } from "../../bot/bot";
import type { Command, CommandParseOptions } from "../../command/types";
import type { Hooks } from "../../hooks/types";
import type { Interaction } from "../../entity/interaction";
import type { Message } from "../../entity/message";
import type { Notice, NoticeEvent, NoticeEventOf, NoticeEventType } from "../../entity/notice";
import type { ActionResponses, BotActions } from "../../protocols/actions";
import type { BotEventMeta, BotEvents } from "../../protocols/events";
import type { SessionType } from "../../entity/session";
import type { SessionPlatformInfo } from "../../internal/session-manager";
import type { UserPlatformInfo } from "../../internal/user-manager";
import type { CronJob } from "../../utils/cron-manager";
import type { CronOptions } from "croner";

export type PluginMessageCallback = (message: Message) => unknown;

/** 消息匹配器: 返回 true 表示该消息交给对应处理器 */
export type MessageMatcher = (message: Message) => boolean;

/** 一条消息回调: 匹配器 + 处理器, 按注册顺序触发 */
export type MessageCallbackEntry = {
	matcher: MessageMatcher;
	handler: PluginMessageCallback;
};

export type PluginInteractionCallback = (interaction: Interaction) => unknown;

/** 交互匹配器: 返回 true 表示该交互交给对应处理器 */
export type InteractionMatcher = (interaction: Interaction) => boolean;

/** 一条交互回调: 匹配器 + 处理器, 按注册顺序触发 */
export type InteractionCallbackEntry = {
	matcher: InteractionMatcher;
	handler: PluginInteractionCallback;
};

export type PluginNoticeCallback<E extends NoticeEvent = NoticeEvent> = (notice: Notice<E>) => unknown;

/** 通知匹配器: 返回 true 表示该通知交给对应处理器 */
export type NoticeMatcher = (notice: Notice) => boolean;

/** 一条通知回调: 匹配器 + 处理器, 按注册顺序触发 */
export type NoticeCallbackEntry = {
	matcher: NoticeMatcher;
	handler: PluginNoticeCallback;
};

/**
 * 通知(成员/会话生命周期事件)回调注册API
 *
 * 通知没有消息体, 无法像消息一样按文本匹配; 路由粒度是事件类型。
 * `on` 会把回调参数收窄到对应事件形状: 订阅 `member.remove` 后,
 * `notice.event.reason` 可直接访问。
 */
export interface PluginNoticeAPI {
	/** 订阅指定类型的通知, 事件形状随类型收窄 */
	on<E extends NoticeEventType>(type: E, handler: PluginNoticeCallback<NoticeEventOf<E>>): void;
	/** 全量接收: 任何通知都会触发, 事件形状由插件自行按 event.type 判别 */
	all(handler: PluginNoticeCallback): void;
	/** 自定义匹配 */
	match(predicate: NoticeMatcher, handler: PluginNoticeCallback): void;
}

/**
 * 交互(按钮点击)回调注册API
 *
 * 路由键是按钮的组件id与回传值, 由发送按钮的插件自己定义, 发送与接收在
 * 同一插件内约定即可。仅跳转型按钮(url)不产生交互回调
 */
export interface PluginInteractionAPI {
	/** 全量接收: 任何交互回调都会触发 */
	all(handler: PluginInteractionCallback): void;
	/** 精确组件id: 被点击按钮的组件id与之相等时触发 */
	on(componentId: string, handler: PluginInteractionCallback): void;
	/** 回传值前缀匹配: data 为 `前缀 + 任意后缀` 时触发 */
	prefix(prefix: string, handler: PluginInteractionCallback): void;
	/** 回传值包含 */
	includes(text: string, handler: PluginInteractionCallback): void;
	/** 回传值正则匹配; 使用 g/y 标识请手动重置 lastIndex */
	regex(regexp: RegExp, handler: PluginInteractionCallback): void;
	/** 自定义匹配 */
	match(predicate: InteractionMatcher, handler: PluginInteractionCallback): void;
}

/**
 * 平台原生事件回调 (逃生舱)
 *
 * `event` 是适配器原样派发的平台包, 框架不解析、不保证形状;
 * `meta` 携带来源适配器与 Bot id。返回值不被等待。
 * 需要回调里反查适配器能力时用 `ctx.adapterEscape(meta.adapter)`,
 * 异步回调里到用时条目可能已随适配器卸载而释放, 拿到 null 要能降级。
 */
export type PlatformEventCallback = (event: Record<string, any>, meta: BotEventMeta) => unknown;

export interface PluginMessageAPI {
	/** 全量接收; 返回注销函数 */
	all(handler: PluginMessageCallback): () => void;
	/** 精确匹配 */
	exact(text: string, handler: PluginMessageCallback): () => void;
	/** 前缀匹配 */
	prefix(prefix: string, handler: PluginMessageCallback): () => void;
	/** 后缀匹配 */
	suffix(postfix: string, handler: PluginMessageCallback): () => void;
	/** 包含 */
	includes(text: string, handler: PluginMessageCallback): () => void;
	/** 正则匹配 */
	regex(regexp: RegExp, handler: PluginMessageCallback): () => void;
	/** 自定义匹配 */
	match(predicate: MessageMatcher, handler: PluginMessageCallback): () => void;
}

export interface PluginCommandAPI {
	/**
	 * 注册指令
	 * @param name 指令名或其别名数组, 可包含空格; 数组第一项为主指令名
	 * @param handler 指令回调
	 */
	register(name: string | string[], handler: Command["handler"], options?: CommandRegisterOptions): Command;
	/**
	 * 注销指令
	 * @param command 要注销的指令
	 */
	unregister(command: Command): void;
	/**
	 * 使用纯文本和参数触发指令
	 * @param name 指令名
	 * @param args 参数
	 * @returns 命中的指令名, 未命中为 false
	 */
	exec(name: string, args: (string | number)[]): string | false;
	/**
	 * 对消息进行匹配
	 * @param message 进行匹配的消息
	 * @returns 命中的指令名, 未命中为 false
	 */
	exec(message: Message): string | false;
}

export type CommandRegisterOptions = {
	permission?: number;
	/** 参数解析方式; 缺省按框架默认, 设 `{ number: false }` 可原样拿到字符串参数 */
	parse?: CommandParseOptions;
}

export interface PluginCronAPI {
	schedule(expression: string | Date, handler: () => void, options?: CronOptions): CronJob;

	jobs(): CronJob[];
}

export interface PluginFileSystemAPI {
	/** 存储根目录 */
	root: string;
	/** 
	 * 读取文件
	 * @param path 读取文件的路径
	 * @param encoding 解码方式
	 */
	read(path: string, encoding: BufferEncoding): Promise<string>;
	read(path: string): Promise<Buffer | NonSharedBuffer>; // 这里兼容5.2的弃用类型
	/** 
	 * 写入文件
	 * @param path 写入文件的路径
	 * @param data 写入的数据
	 */
	write(path: string, data: string | NodeJS.ArrayBufferView): Promise<void>;
	/**
	 * 向文件末尾追加数据
	 * @param path 写入文件的路径
	 * @param data 追加数据
	 */
	append(path: string, data: string | NodeJS.ArrayBufferView): Promise<void>;

	/**
	 * 删除文件/目录
	 * @param path 要删除的文件路径
	 * @param options 删除选项
	 */
	remove(path: string, options?: RmOptions): Promise<void>;

	/**
	 * 创建文件夹
	 * @param path 目标目录路径
	 * @param options mkdir 选项
	 */
	mkdir(path: string, options?: MakeDirectoryOptions): Promise<void>;

	/**
	 * 更改文件名
	 * @param path 要改名的文件路径
	 * @param name 新名字
	 */
	rename(path: string, name: string): Promise<void>;

	/**
	 * 复制文件
	 * @param from 源文件
	 * @param to 目标路径
	 */
	copy(from: string, to: string): Promise<void>;

	/**
	 * 检查指定文件是否存在
	 * @param path 目标文件是否存在
	 */
	exists(path: string): Promise<boolean>;
	/**
	 * 列出目录下的条目
	 * @param path 目标目录, 缺省为存储根目录
	 */
	list(path?: string): Promise<string[]>;
	/**
	 * 获取文件状态
	 * @param path 目标文件路径
	 */
	stat(path: string): Promise<Stats>;
}

/**
 * 只读文件系统 API: 摘除全部写入类操作
 *
 * 只读根(插件代码目录)在类型层面就不提供写入入口,
 * 运行时另有 FileSystemAPI.assertWritable 兜底
 */
export type ReadonlyFsAPI = Omit<
	PluginFileSystemAPI,
	"write" | "append" | "remove" | "mkdir" | "rename" | "copy"
>;

export interface KVInitOptions {
	wal?: boolean;
	synchronous?: "off" | "normal" | "full" | "extra";
	busyTimeout?: number;
	prepareCache?: boolean;
}

export interface KVListOptions {
	limit?: number;
	offset?: number;
}

export interface PluginKVAPI {
	/** 初始化kv存储, 需显式调用 */
	init(options?: KVInitOptions): void;
	/**
	 * 读取键值
	 * @param key 键
	 * @param defaultValue 键不存在时返回的默认值
	 */
	get<T = unknown>(key: string, defaultValue?: T): T | undefined;
	/**
	 * 写入键值, 值必须可 JSON 序列化 (string/number/boolean/null/object/array)
	 * @param key 键
	 * @param value 值
	 */
	set(key: string, value: unknown): void;
	/**
	 * 批量写入kv, 值必须可JSON序列化
	 * @param entries 可迭代键值对
	 */
	setMany(entries: Iterable<readonly [string, unknown]>): void;
	/**
	 * 键是否存在
	 * @param key 键
	 */
	has(key: string): boolean;
	/**
	 * 删除键
	 * @param key 键
	 * @returns 是否存在并被删除
	 */
	delete(key: string): boolean;
	/** 清空当前插件的全部键值 */
	clear(): void;
	/**
	 * 按键名前缀清理值
	 * @param prefix 要清理的键前缀
	 */
	clearPrefix(prefix: string): number;
	/** 列出全部键 */
	keys(): string[];
	/** 列出全部键值对 */
	entries(): [string, unknown][];
	/**
	 * 计算指定前缀的键值对数量
	 * @param prefix 键名前缀
	 */
	count(prefix?: string): number;
	/**
	 * 在单个事务里执行 fn; fn 抛错则整体回滚
	 * @param fn 要处理的事务, better-sqlite3要求该函数必须是同步函数
	 */
	tx<T>(fn: () => T): T;
	/** 
	 * 列出指定前缀的键值对
	 * @param prefix 需要列出的键名前缀
	 * @param options 分页参数(limit 缺省 -1 不限, offset 缺省 0)
	 */
	list<T = unknown>(prefix?: string, options?: KVListOptions): [string, T][];
}

/**
 * 跨重载暂存 (只存在于内存)
 *
 * 与 `kv` 的分工只看一件事: **重启之后还有人把它写回来吗?**
 * - 只有插件代码在 `init` 里写进来的(其他插件注册进来的词条、运行时算出的中间结果),
 *   用 `memory` —— 它跟着宿主实例活到进程结束, 本插件被停用再启用、模块被重建都还在,
 *   重启则自然清零(反正插件会重新注册一遍);
 * - WebUI 手工加的、指令加的、重启后没人负责补写的, 用 `kv` —— 它落盘, 才是真的持久。
 *
 * 存进去和取出来的都是**副本**: 值经结构化复制, 与插件手里的对象互不影响,
 * 因此改了本地对象不会偷偷改到暂存值, 反过来也一样。
 * 代价是值只能是可复制的数据 —— 函数、Symbol、循环引用一律抛错;
 * 类实例会被剥成普通对象(原型与方法丢失), 别指望取回来还能调用它的方法。
 *
 * 桶按插件 id 归属, 插件之间互相看不见; 卸载**本**插件不清空(那是重载),
 * 插件目录从磁盘上消失时随注册表条目一起丢弃。
 */
export interface PluginMemoryAPI {
	/**
	 * 读取暂存值
	 * @param key 键
	 * @param defaultValue 键不存在时的返回值
	 */
	get<T = unknown>(key: string, defaultValue?: T): T | undefined;
	/**
	 * 写入暂存值
	 * @param key 键
	 * @param value 可复制的数据; 含函数/Symbol/循环引用时抛出 StateError
	 */
	set(key: string, value: unknown): void;
	/**
	 * 键是否存在
	 * @param key 键
	 */
	has(key: string): boolean;
	/**
	 * 删除键
	 * @param key 键
	 * @returns 是否存在并被删除
	 */
	delete(key: string): boolean;
	/** 列出全部键 */
	keys(): string[];
	/** 列出全部键值对(值为副本) */
	entries(): [string, unknown][];
	/** 当前暂存的键数量 */
	size(): number;
}

/**
 * 使插件可操作webui
 * @todo 尚未实现(apis/webui.ts 仍为空文件)
 */
export interface PluginWebUIAPI {
	/**
	 * 注册一个插件路由
	 * @param path 注册的路由, 会注册为`/api/bot/${botId}/plugin/${pluginId}/${PATH}`
	 * @param handler 请求处理器, 处理完请求返回响应结果
	 */
	route(path: string, handler: (req: Request) => unknown | Promise<unknown>): void;
}

/**
 * 插件配置变更回调
 * @param key 发生变化的配置项路径(点号分隔), 如 "offset" / "pro-group.extra"
 * @param value 新值
 * @param oldValue 旧值
 */
export type PluginConfigWatcher = (key: string, value: unknown, oldValue: unknown) => void;

/**
 * 插件配置的只读视图
 *
 * 配置值由 WebUI 修改; 插件与 WebUI 共享同一个配置实例,
 * 因此每次 get 读到的都是最新值 —— 除非插件自己把返回值缓存了下来。
 *
 * 插件自己的可变状态请使用 `kv` / `fs`; 配置属于用户, 插件只读。
 */
export interface PluginConfigAPI {
	/**
	 * 取配置项, 支持点号路径与数组下标:
	 * `get("offset")` / `get("pro-group.extra")` / `get("groups.0.id")`
	 * @param key 属性路径
	 * @param fallback 未配置时的返回值
	 */
	get<T = unknown>(key: string, fallback?: T): T;
	/** 该配置项是否有值 (值为 undefined 视为没有) */
	has(key: string): boolean;
	/** 一份配置值副本 */
	all(): Record<string, any>;
	/**
	 * 监听配置变更
	 *
	 * 仅用户通过 WebUI 改动配置时触发(载入配置不算变更);
	 * 一次更新里每个发生变化的配置项调用一次回调。
	 * 上下文释放时监听自动注销。
	 *
	 * @param handler 变更回调
	 * @returns 取消监听
	 */
	watch(handler: PluginConfigWatcher): () => void;
}

/**
 * Action 处理器
 *
 * 必须返回一个响应对象: 动作已按 meta.adapter 路由到对应适配器,
 * "不归我管" 不是合法状态 —— 返回 undefined 会被框架记为未处理
 * (ADAPTER_UNHANDLED), 调用方只能拿到一个没有原因的失败。
 */
export type ActionHandler = <T extends BotActions>(action: T, extra?: Record<string, any>) => Promise<ActionResponses[T["type"]]>;

export interface PluginBotAPI {
	/** Bot ID */
	id: string;
	/** Bot名字 */
	name: string | null;
}

/** 适配器插件专用的 Bot API: 追加事件派发与动作处理器注册 */
export interface AdapterBotAPI extends PluginBotAPI {
	/** 以本适配器为来源派发一个事件 */
	dispatch(event: BotEvents): void;
	/** 注册一个动作处理器 */
	onAction(handler: ActionHandler): void;
	/** 派发平台原生事件(逃生舱): 只投递给订阅了本适配器的插件 */
	dispatchPlatformEvent(event: Record<string, any>): void;
}

/**
 * 用户标识 API (插件视图: 只查不建)
 *
 * 插件不应隐式创建账号 —— 落账由适配器收到平台事件时完成。
 * 需要"取或建"时使用适配器视图的 `AdapterUserAPI.resolve`。
 */
export interface PluginUserAPI {
	/**
	 * 纯查询: 根据平台与平台用户 ID 查找账号 UUID, 不产生任何写入
	 * @returns 账号 UUID; 账号不存在时为 null
	 */
	get(platform: string, id: string): string | null;
	/** 查询账号的平台信息 (按账号 UUID 反查) */
	query(uuid: string): UserPlatformInfo | null;
	/**
	 * 通过用户账号id查询跨平台id, 账号id不存在时返回null
	 * @param accountId 用户账号id
	 */
	getUnion(accountId: string): string | null;
}

/** 适配器插件的用户 API: 适配器是平台账号的来源, 需要落地账号记录 */
export interface AdapterUserAPI extends PluginUserAPI {
	/**
	 * 取平台账号 UUID, 不存在则新建 (会写入账号与内部组记录)
	 * @returns 账号 UUID
	 */
	resolve(platform: string, id: string): string;
}

/**
 * 会话标识 API (插件视图: 只查不建)
 *
 * 与 `PluginUserAPI` 同理: 会话的创建发生在适配器派发事件时。
 */
export interface PluginSessionAPI {
	/**
	 * 纯查询: 根据平台, 类型与平台会话 ID 查找会话 UUID, 不产生任何写入
	 * @returns 会话 UUID; 会话不存在时为 null
	 */
	get(platform: string, type: SessionType, id: string): string | null;
	/** 查询会话的平台信息 (按会话 UUID 反查) */
	query(uuid: string): SessionPlatformInfo | null;
}

/** 适配器插件的会话 API: 追加"取或建" */
export interface AdapterSessionAPI extends PluginSessionAPI {
	/**
	 * 取平台会话 UUID, 不存在则新建
	 * @returns 会话 UUID
	 */
	resolve(platform: string, type: SessionType, id: string): string;
}

/**
 * 事件过滤器
 *
 * 返回 false 表示拦截该事件: 它不会再进入收到它的那个 Bot 的处理链。
 * `bot` 是收到事件的 Bot, 便于做"只在某些 Bot 上放行"的判断。
 *
 * `meta` 是该事件的来源元数据(适配器 id / Bot id)。多个适配器可能共用同一个
 * `platform`(例如 QQBot 与 OneBot11 都是 `qq`), 需要区分"是哪个适配器收到的"
 * 时只能看这里。
 */
export type PluginEventFilter = (event: BotEvents, bot: Bot, meta: BotEventMeta) => boolean;

/**
 * 事件观察回调
 *
 * 第四个参数 `accepted` 表示该事件是否通过了全部过滤器: 恒为 `true`, 除非注册时
 * 声明了 `includeFiltered`(见 {@link PluginEventAPI.observe}), 那种情况下被拦下的
 * 事件也会回调, 并把 `accepted` 置为 `false`。
 * 返回值不被等待。
 */
export type PluginEventObserver = (
	event: BotEvents,
	bot: Bot,
	meta: BotEventMeta,
	accepted: boolean,
) => unknown;

/** `observe` 的选项 */
export interface PluginEventObserveOptions {
	/**
	 * 被过滤器拦下的事件是否也要回调, 默认 `false`
	 *
	 * 默认只在事件“真的会进入处理链”时才观察 —— 被拦下的消息不产生任何业务影响。
	 * 需要在拦截发生的同时也计数(例如判断“我拦掉的是不是本来就只有一端收到”)时
	 * 打开它; 回调可通过 `accepted` 区分两种情况。
	 */
	includeFiltered?: boolean;
}

/**
 * Hook API (仅服务插件可用)
 *
 * 与 `PluginEventAPI` 的分工: `event` 作用于事件传播本身(实体构造之前),
 * `hook` 作用于框架内部更细的流程节点 —— 消息处理、指令执行、动作转发与各模块启停。
 * 见 `Hooks` 的 hook 名清单。
 *
 * 钩子分两类, 区别在**埋点位置**:
 * - `before.*`: 事情还没发生, 处理器可返回 `{ cancel: true }` 拦住;
 * - `after.*`: 事情已经发生, 处理器是 `AfterHookHandler` (返回值 void), 类型上就写不出取消;
 *   分发时全部处理器都会被调用, 不短路。
 *
 * 只开放 `register`: 分发由框架在埋点处自行调用, 不外放 —— 所以两类钩子用同一个
 * 注册入口, 由名字区分即可。
 */
export interface PluginHookAPI {
	/**
	 * 注册某 hook 的 handler
	 * @param name hook 名 (`before.*` 可取消, `after.*` 只通知)
	 * @param handler 处理器
	 * @returns 注销函数(随上下文释放自动注销)
	 */
	register<N extends keyof Hooks>(name: N, handler: Hooks[N]): () => void;
}

/**
 * 事件 API (仅服务插件可用)
 *
 * 适配器派发的事件先经过所有服务插件的过滤器, 再交给 Bot 处理:
 * 任一过滤器返回 false, 该事件就被丢掉。因此它能改变事件传播本身,
 * 而不只是“收到消息后做点什么” —— 例如只放行 `message.create`,
 * 挡住其他类型的事件。
 *
 * 过滤器抛错时按放行处理并记录日志: 拦截是显式意图, 不能因为一个出错
 * 的过滤器就让事件无声消失。
 */
export interface PluginEventAPI {
	/**
	 * 注册事件过滤器
	 * @param predicate 返回 false 表示拦截该事件
	 */
	filter(predicate: PluginEventFilter): void;
	/**
	 * 注册事件观察回调
	 *
	 * 与 `filter` 的区别: 不返回拦截结果, 只观察; 对通过过滤的事件触发,
	 * 包括 EntityFactory 不认识、不会被任何处理链消费的裸事件。
	 * @param handler 事件回调
	 * @param options 见 {@link PluginEventObserveOptions}; 缺省只观察通过过滤的事件
	 */
	observe(handler: PluginEventObserver, options?: PluginEventObserveOptions): void;
}
