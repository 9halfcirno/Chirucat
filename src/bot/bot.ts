import path from "path";
import { PluginManager, type PluginToggleResult } from "../plugin/manager";
import { BotStateManager } from "./state-manager";
import { SettingsDomain } from "../config/settings/manager";
import { botSettings, botSettingsFile, type BotSettings } from "../config/settings/domains/bot";
import { MessageHandler } from "./message-handler";
import { InteractionHandler } from "./interaction-handler";
import { NoticeHandler } from "./notice-handler";
import type { BotConfig } from "./types";
import type { BotEventMeta, BotEvents } from "../protocols/events";
import { EntityFactory } from "../entity/factory";
import { Interaction } from "../entity/interaction";
import { Notice } from "../entity/notice";
import type { Core } from "../core";
import { CommandManager } from "../command/manager";
import EventEmitter from "events";
import type { ActionResponses, BotActions } from "../protocols/actions";
import type { MessageSend } from "../protocols/action/message-send";
import { StateError } from "../errors/state-error";
import Logger, { getLogLevel, LOG_LEVELS } from "../utils/logger";
import { concatBlocks } from "../entity/message";

/**
 * 一个 Bot: 一组插件的独立容器
 *
 * 运行态(running / 插件的实际 status)与持久化期望态(`state`)分开:
 * 期望态是 state.json 的权威内容, 运行态只在内存, 由 applyDesired 收敛过来。
 */
export class Bot extends EventEmitter {
	logger: Logger;
	id: string;
	name: string | null = null;
	path: string;
	message = new MessageHandler(this);
	/** 交互处理链: 按钮点击等组件交互, 无指令匹配环节 */
	interaction = new InteractionHandler(this);
	/** 通知处理链: 成员/会话生命周期等无消息体事件, 无指令匹配环节 */
	notice = new NoticeHandler(this);
	/**
	 * 指令管理器: 构造时注入 Core 的 Hook 总线, 用于在指令执行前分发埋点。
	 * 不能用字段初始化器: 字段初始化早于构造函数体, 那时 `this.core` 尚未赋值。
	 */
	command: CommandManager;
	plugin = new PluginManager(this);

	/** 持久化启停状态(期望态) */
	readonly state: BotStateManager;

	/**
	 * 该 Bot 的设置域 (值文件就是本目录下的 config.json)
	 *
	 * 与 state.json 的分工: 这里放用户意图(身份与展示), 期望启停态在 state.json。
	 * 挂在 Bot 上而不是 core.settings: 它的数量与生命周期跟随 Bot, 且不该出现在
	 * WebUI 的全局设置列表里。
	 */
	readonly settings: SettingsDomain<BotSettings>;

	/** Bot 是否处于运行中(已启动且未停止) */
	running = false;
	/** Bot 上次运行时间, 初始为对象创建时间 */
	runningAt = Date.now();

	/** 收敛串行化: 外部改动与 WebUI 操作不会交错启停 */
	private applying: Promise<void> = Promise.resolve();

	/** 已释放: 不再响应状态文件变化 */
	private disposed = false;

	/** 取消状态变更监听 */
	private unwatchState: (() => void) | null = null;

	constructor(config: BotConfig, readonly core: Core) {
		super();
		this.logger = new Logger(`Bot ${config.id}`, { tag: config.id })
		this.path = config.path;
		this.id = config.id;
		this.name = config.name || null;
		this.command = new CommandManager({ hookBus: this.core.hooks });
		this.state = new BotStateManager(path.join(this.path, "state.json"));
		this.settings = new SettingsDomain<BotSettings>(`bot:${this.id}`, {
			schema: botSettings,
			file: botSettingsFile(this.path),
			// 框架域损坏时按默认值重建, Bot 域不行: id 的默认值是空串, 而它同时是
			// 目录名与索引键 —— 重建会造出一个身份不明的 Bot。损坏就如实抛错,
			// 由 scan 跳过这个目录, 用户修好文件后重启即可。
			onError: "throw",
			apply: (values) => { this.syncName(values); },
		});
	}

	/** 把设置里的名称同步到内存; id 不可改, 无需同步 */
	private syncName(values: BotSettings): void {
		this.name = values.name || null;
	}

	/**
	 * 载入持久化状态并开始监听其变化
	 *
	 * 由 BotManager.scan 在实例创建后调用。开始监听后, 外部(含手工编辑)
	 * 改动 state.json 会自动收敛运行态。
	 */
	async initState() {
		await this.state.load();

		// 设置域与状态域同批就绪: 名称在插件初始化之前就该是对的
		await this.settings.load();

		this.unwatchState = this.state.watch(() => {
			// 监听回调不等待收敛, 失败只记录: 外部改动引发的收敛不该打断任何主流程
			void this.applyDesired().catch((e) => {
				this.logger.error("应用状态文件变更失败", e);
			});
		});

		this.state.startWatching();
	}

	/**
	 * 启动Bot: 扫描插件, 并按期望的插件列表启用插件。
	 *
	 * 基本只改变运行态, 不写 state.json —— 期望态由 setEnable 或外部改文件表达。
	 * 例外是起不来的插件: 加载失败的 id 会从期望列表移除(见 dropUnstartable),
	 * 否则文件里记着"开着"、界面上却是"关着"。
	 *
	 * 与其余运行态变更共用同一条串行队列: 不排队的话, 并发 start 会重复扫描/同步,
	 * 且 delete 释放时无法等到启动中的流程结束, 会留下无人释放的插件实例。
	 */
	async start() {
		return this.serialize(() => this.startInternal());
	}

	/** 入队后的启动实现: 调用方必须已持有串行队列 */
	private async startInternal() {
		if (this.running) return; // 幂等
		this.runningAt = Date.now();

		// Hook 埋点: Bot 启动之前, 可被服务插件取消
		if (this.core.hooks.dispatch("before.bot.enable", this)) {
			this.logger.log(`Bot ${this.id} 启动被 Hook 取消`);
			return;
		}

		await this.plugin.scan({ global: "plugins", bot: path.join(this.path, "plugins") });
		await this.dropUnstartable(await this.plugin.syncState());

		this.running = true;
		this.logger.log(`${this.name || this.id} 启动成功`);
	}

	/**
	 * 关闭Bot: 卸载全部启用插件。
	 *
	 * 同样只改运行态, 不写 state.json: 停一次不等于"以后都别启动"。
	 * 与 start 共用串行队列, 避免与启动交错、也避免 delete 在卸载途中删目录。
	 */
	async stop() {
		return this.serialize(() => this.stopInternal());
	}

	/** 入队后的停止实现: 调用方必须已持有串行队列 */
	private async stopInternal() {
		if (!this.running) return; // 幂等
		this.running = false; // 先置位, 防止重入

		await this.unloadAll();
		this.logger.log(`${this.name || this.id} 停止成功`);
	}

	/** 卸载当前全部已启用插件(按注册顺序) */
	private async unloadAll() {
		for (const plugin of [...this.plugin.enabledPlugins]) {
			await this.plugin.unload(plugin.id);
		}
	}

	/**
	 * 设置期望启用状态(WebUI 等外部入口)
	 *
	 * 先收敛运行态, 成功后才落盘: 避免出现"文件里写着启用, 实际没跑起来"的假启用。
	 * @param enable 是否启用
	 */
	async setEnable(enable: boolean) {
		await this.serialize(async () => {
			enable ? await this.startInternal() : await this.stopInternal();
			await this.state.setEnable(this.running);
		});
	}

	/**
	 * 设置单个插件的期望启用状态
	 *
	 * 与 setEnable 一致: 先收敛(加载/卸载)成功, 再写入偏好; 依赖连带改变的
	 * 插件一并落盘(见 `PluginManager.setEnabled`)。
	 * 插件只能在 Bot 运行时加载, 因此 Bot 未运行时无法更改。
	 * @param id 插件 id
	 * @param enabled 是否启用
	 * @returns 目标插件收敛后的运行态与被连带改变的插件 id
	 */
	async setPluginEnabled(id: string, enabled: boolean): Promise<PluginToggleResult> {
		return this.serialize(async () => {
			if (!this.running) throw new StateError(`Bot ${this.id} 未运行, 无法更改插件状态`);

			return this.plugin.setEnabled(id, enabled);
		});
	}

	/**
	 * 清理起不来的插件: 把期望启用但没跑起来的 id 从期望态移除
	 *
	 * 所见即所得 —— 运行态给不出来的插件不该继续留在 state.json 里, 否则
	 * 界面显示"关着"而文件记着"开着", 下次启动还会再试一遍。插件起不来
	 * 是插件的问题, 靠日志暴露即可, 不需要框架替它保留一份做不到的期望。
	 * @param failed syncState 报告的失败插件 id
	 */
	private async dropUnstartable(failed: readonly string[]) {
		if (!failed.length) return;

		const dropped = await this.state.setEnabledMany(failed, false);
		if (dropped) this.logger.warn(`已从期望启用列表移除起不来的插件: ${failed.join(", ")}`);
	}

	/**
	 * 重新扫描插件目录, 让插件注册表与磁盘对齐
	 *
	 * 只更新注册表, 不加载/卸载任何插件: 已启用插件的实例不被替换, 运行中的插件不受影响,
	 * 也不写 state.json。未运行的 Bot 同样可以扫描(只登记清单, 不加载模块),
	 * 供 WebUI 在启动前展示插件列表。
	 *
	 * 与启停走同一条串行队列: 扫描会替换非启用状态的插件实例并释放其上下文,
	 * 若与正在进行的加载交错, 会把加载到一半的插件拆掉。
	 */
	async refreshPlugins() {
		await this.serialize(() => this.plugin.scan({
			global: "plugins",
			bot: path.join(this.path, "plugins"),
		}));
	}

	/**
	 * 让运行态收敛到持久化的期望态
	 */
	async applyDesired(): Promise<void> {
		await this.serialize(() => this.converge());
	}

	/**
	 * 把所有会改变运行态的操作排进同一条队列
	 *
	 * 外部改动(applyDesired)与 WebUI 操作(setEnable/setPluginEnabled)可能同时发生,
	 * 交错执行会出现“刚启动又被停掉”这类结构性竞争, 因此统一串行。
	 * 队列内部不再调用本方法, 避免自锁。
	 */
	private serialize<T>(task: () => Promise<T>): Promise<T> {
		const run = this.applying.then(() => {
			// 栅栏: Bot 已释放就不再执行任何运行态变更
			if (this.disposed) throw new StateError(`Bot ${this.id} 已释放, 不再接受状态变更`);
			return task();
		});
		this.applying = run.then(() => undefined, () => undefined);
		return run;
	}

	/** 单次收敛: 先对齐 Bot 启停, 再对齐插件 */
	private async converge() {
		if (this.disposed) return;

		const desired = this.state.get();

		if (desired.enable && !this.running) {
			// start 内部已经 scan + 按期望加载插件, 这里不能再同步一次:
			// 加载失败的插件停在 error 状态, 重复同步会让它把 init 再跑一遍
			await this.startInternal();
			return;
		}

		if (!desired.enable && this.running) {
			await this.stopInternal();
			return;
		}

		// 启停无需变更: 只把插件对齐到期望列表
		if (this.running) await this.dropUnstartable(await this.plugin.syncState(desired.enabledPlugins));
	}

	/**
	 * 从状态文件重读并收敛运行态(供 Core 启动、BotManager 批量收敛使用)
	 */
	async syncState() {
		await this.state.load();
		await this.applyDesired();
	}

	/**
	 * 释放: 停止运行并停止监听状态文件; 幂等
	 *
	 * 删除 Bot 或退出进程前应当调用, 否则残留的监听会在目录消失后继续被触发。
	 */
	async dispose() {
		if (this.disposed) return;
		this.disposed = true;

		// 先立在途任务跑完: 队列里可能正有一次启停进行到一半,
		// 不等它结束就拆监听, 会留下一个已经没有人管的运行态。
		await this.applying.catch(() => { /* 在途任务的失败不影响释放 */ });

		this.unwatchState?.();
		this.unwatchState = null;
		this.state.close();
		this.settings.close();

		// 队列已排空: 此刻仍挂着的已启用插件(运行中的 Bot, 或 stop 中途失败留下的)
		// 必须在调用方删目录之前全部卸载, 否则实例成孤儿、卸载还会和删目录并行
		this.running = false;
		await this.unloadAll();
	}

	dispatch(event: BotEvents, meta: BotEventMeta) {
		// 服务插件可拦截事件传播: 任一过滤器返回 false, 该事件不再进入本 Bot 的处理链
		const accepted = this.core.services.filterEvent(event, this, meta);

		// 观察发生在**过滤结果已知**之后: 默认只观察放行的事件, 声明了 includeFiltered
		// 的观察者能连被拦下的一起看到(并靠 accepted 区分)
		this.core.services.observeEvent(event, this, meta, accepted);

		if (!accepted) return;

		const entity = EntityFactory.create(event, meta, this);
		if (!entity) return;
		if (entity instanceof Interaction) {
			this.interaction.handle(entity);
		} else if (entity instanceof Notice) {
			this.notice.handle(entity);
		} else {
			this.message.handle(entity);
		}
	}

	dispatchPlatformEvent(event: Record<string, any>, meta: BotEventMeta) {
		this.plugin.handlePlatformEvent(event, meta);
		this.core.services.handlePlatformEvent(event, meta);
	}

	/** 本 Bot 的适配器逃生舱注册表: Entity.escape 按事件来源查询 */
	get adapterExports() {
		return this.plugin.adapterExports;
	}

	/**
	 * 将Action转发给对应的适配器插件
	 * @param action Action对象
	 * @param adapter 适配器插件的id
	 * @param extra 额外数据, 应从对应event.extra取
	 */
	async action<T extends BotActions>(action: T, adapter: string, extra?: Record<string, any>): Promise<ActionResponses[T["type"]]> {
		if (this.core.hooks.dispatch("before.action.send", { action, bot: this.id, adapter, extra })) return {
			success: false,
			error: "Hook钩子取消了该动作",
			code: "HOOK_CANCELED"
		};
		
		if (action.type === "message.send") {
			this._logMsgAction(action);
			this.recordSend(action);
		}

		const response = await this.plugin.handleAction(action, adapter, extra);

		// 适配器抛错时走不到这里 —— 那意味着“到底发没发出去”是未知的。
		this.core.hooks.notify("after.action.send", {
			action,
			adapter,
			bot: this.id,
			response,
			extra,
		});

		return response;
	}

	private _logMsgAction(action: MessageSend) {
		// 与接收侧日志一致: 只有 debug/info 级别才构建, 避免无谓的会话查询与块拼接
		if (LOG_LEVELS.indexOf(getLogLevel()) >= 2) return;

		try {
			const sinfo = this.core.session?.query(action.session);
			const txt = typeof action.message === "string"
				? action.message
				: concatBlocks(action.message);

			this.logger.log(
				`[发][${sinfo?.platform} ${sinfo?.type}:${sinfo?.id || "unknown"}]\n` +
				`<Bot> ${txt}`
			);
		} catch (e) {
			// 辅助日志不该影响发送主流程
			this.logger.debug(`打印发送消息日志失败: ${e instanceof Error ? e.message : e}`);
		}
	}

	/**
	 * 记录一条 Bot 发出的消息
	 *
	 * 统计的是发送动作而非投递结果; 属于辅助功能, 任何失败都不应影响发送主流程,
	 * 会话查不到时直接放弃这条记录。
	 */
	private recordSend(action: MessageSend) {
		const stats = this.core.statistics;
		if (!stats) return;

		try {
			const session = this.core.session?.query(action.session);
			if (!session) return;

			stats.recordSend(action, {
				botId: this.id,
				platform: session.platform,
				sessionType: session.type,
			});
		} catch (e) {
			// 同日志: 统计失败不能阻断发送
			this.logger.debug(`记录发送统计失败: ${e instanceof Error ? e.message : e}`);
		}
	}
}
