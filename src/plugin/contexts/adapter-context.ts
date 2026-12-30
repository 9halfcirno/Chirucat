import type { ActionResponses, BotActions } from "../../protocols/actions";
import type { ActionErrorCode } from "../../protocols/errors";
import type { BotEvents } from "../../protocols/events";
import { StateError } from "../../errors/state-error";
import { PluginExports } from "../exports";
import { PluginContext } from "./context";
import type { ActionHandler, AdapterBotAPI, AdapterSessionAPI, AdapterUserAPI } from "./types";
import type { Plugin } from "../plugin";

export class AdapterContext extends PluginContext {
	/** 适配器注册的动作处理器, 按注册顺序依次尝试 */
	private actionHandlers: ActionHandler[] = [];

	/** 适配器视角的 Bot: 追加事件派发与动作处理注册, 运行时值在构造函数里写入 */
	declare bot: AdapterBotAPI;

	/**
	 * 适配器视角的用户: 追加"取或建"
	 *
	 * 适配器是平台标识的来源, 需要在派发事件时落地账号记录;
	 * 普通插件视角(基类)只有 get/query, 不会隐式创建。
	 */
	override user: AdapterUserAPI = {
		get: (platform, id) => this._bot.core.user!.get(platform, id),
		query: (uuid) => this._bot.core.user!.query(uuid),
		resolve: (platform, id) => this._bot.core.user!.resolve(platform, id),
		getUnion: (accountId) => this._bot.core.user!.getUnion(accountId)
		
	};

	/** 适配器视角的会话: 追加"取或建", 理由同 user */
	override session: AdapterSessionAPI = {
		get: (platform, type, id) => this._bot.core.session!.get(platform, type, id),
		query: (uuid) => this._bot.core.session!.query(uuid),
		resolve: (platform, type, id) => this._bot.core.session!.resolve(platform, type, id),
	};

	constructor(
		plugin: Plugin,
		exports: PluginExports,
		serviceExports: PluginExports | null = null,
		adapterExports: PluginExports = new PluginExports(),
		memory: Map<string, unknown>,
	) {
		if (plugin.manifest.type !== "adapter") throw new Error(`Plugin Context: AdapterContext仅 type: adapter 的插件可创建`)
		super(plugin, exports, serviceExports, adapterExports, memory);

		this.bot = {
			id: this._bot.id,
			name: this._bot.name,
			/**
			 * 为Bot触发一个BotEvent
			 * @param event Bot事件
			 */
			dispatch: (event: BotEvents) => {
				this.assertAlive("触发事件");
				this._bot.dispatch(event, {
					adapter: this._manifest.id,
					bot: this._bot.id
				});
			},
			/**
			 * 注册处理Bot动作的方法
			 * @param handler Action处理器
			 */
			onAction: (handler) => {
				this.actionHandlers.push(handler);
			},
			/** 派发平台原生事件 */
			dispatchPlatformEvent: (event: Record<string, any>) => {
				this.assertAlive("派发平台原生事件");
				this._bot.dispatchPlatformEvent(event, {
					adapter: this._manifest.id,
					bot: this._bot.id
				})
			}
		}
	}

	/**
	 * 适配器逃生舱导出
	 *
	 * 适配器的导出不是普通插件那种"可被 require 的能力", 而是绑定在事件来源上的
	 * 私有面(原始接口、平台专属能力)。因此它走独立的 bot 级注册表,
	 * 消费者只能经 `Entity.escape` 或 `ctx.adapterEscape` 按事件来源取用。
	 */
	set escape(escape: unknown) {
		this.assertAlive("设置适配器逃生舱");
		this._adapterExports.setExports(this._manifest.id, escape, this);
	}

	get escape(): unknown {
		return this._adapterExports.getExports(this._manifest.id);
	}

	/** 适配器不再支持 `ctx.exports`(避免与普通插件能力导出混淆), 请改用 `ctx.escape` */
	override set exports(_value: unknown) {
		throw new StateError("适配器不支持 ctx.exports, 请改用 ctx.escape 发布逃生舱导出");
	}

	override get exports(): unknown {
		throw new StateError("适配器不支持 ctx.exports, 请改用 ctx.escape 读取逃生舱导出");
	}

	async handleAction<T extends BotActions>(
		action: T,
		extra?: Record<string, any>
	): Promise<ActionResponses[T["type"]]> {
		for (const handler of this.actionHandlers) {
			// handler 抛异常不能让它直接 reject 出去: 本方法的契约是"总能给出响应对象",
			// 否则 msg.reply() 会以一个未捕获异常的形式收场, 比 success:false 更难定位。
			try {
				const response = await handler(action, extra);
				if (response) return response;
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				this.logger.error(`适配器处理动作 ${action.type} 时抛出异常: ${msg}`);
				return this.failure<T>(msg, "ADAPTER_ERROR");
			}
		}

		// 如果遍历完都没有 handler 给出响应, 直接返回框架层统一的 success: false。
		// 静默失败会让调用方只看到 success:false 而无从定位, 这里必须留痕:
		// 动作已由 PluginManager 按 meta.adapter 路由到本插件, 所以"没处理"是缺陷, 不是分工
		this.logger.warn(
			`适配器未处理动作 ${action.type}: 插件 ${this._manifest.id} 注册了 ${this.actionHandlers.length} 个Action处理器, ` +
			`均未返回响应`
		);
		return this.failure<T>("Adapter did not handled this action", "ADAPTER_UNHANDLED");
	}

	/** 统一的失败响应: 本方法的契约是"总能给出响应对象", 不允许 undefined */
	private failure<T extends BotActions>(error: string, code: ActionErrorCode): ActionResponses[T["type"]] {
		return {
			success: false,
			error,
			code
		} as ActionResponses[T["type"]];
	}

	override async dispose() {
		await super.dispose();
		this.actionHandlers = [];
	}
}
