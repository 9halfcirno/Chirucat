import { Message } from "../entity/message";
import CommandParser from "./parser";
import Logger from "../utils/logger";
import type { HookBus } from "../hooks/bus";

const logger = new Logger("CommandManager");
import type { Command, CommandArgs, CommandManagerOption, CommandParseOptions } from "./types";

/**
 * 取指令的全部名字(主名 + 别名), 保持声明顺序, 去空、去重。
 * 数组第一项即主指令名。
 */
function commandNames(command: Command): string[] {
	const raw = Array.isArray(command.name) ? command.name : [command.name];
	const names: string[] = [];
	for (const name of raw) {
		if (typeof name === "string" && name.length > 0 && !names.includes(name)) {
			names.push(name);
		}
	}
	return names;
}

export class CommandManager {
	prefix: string = "/";

	/**
	 * Hook 总线; 未接入时为 undefined, 跳过 `before.command.handle` 分发。
	 */
	private readonly hookBus?: HookBus;

	/**
	 * 存储指令名 -> 所有指令对象
	 */
	commands = new Map<string, Command[]>();

	constructor(option: CommandManagerOption) {
		if (option.prefix) {
			this.prefix = option.prefix;
		}
		if (option.hookBus) {
			this.hookBus = option.hookBus;
		}
	}

	/**
	 * 使用纯文本和参数触发指令
	 * @param name 指令名
	 * @param args 参数
	 * @returns 命中的指令名, 未命中为 false
	 */
	exec(name: string, args?: (string | number)[]): string | false;
	/**
	 * 对消息进行匹配
	 * @param message 进行匹配的消息
	 * @returns 命中的指令名, 未命中为 false
	 */
	exec(message: Message): string | false;

	exec(message: Message | string, args?: (string | number)[]) {
		let text: string;
		if (message instanceof Message) {
			text = message.text;
		} else text = message;

		if (typeof message === "string" || text.startsWith(this.prefix)) { // 如果是字符串调用、以前缀开头
			if (typeof message !== "string") text = text.slice(this.prefix.length); // 如果是用户消息 -> 移除前缀
			let command: string | null = null;
			for (let com of this.commands.keys()) { // O(n)获取前缀最长的指令
				if (text.startsWith(com)) { // 前缀匹配到了
					if (command === null) {
						command = com; continue;
					}
					if (com.length > command.length) {
						command = com; // 如果com比command更长, 就把command改成com
					}
				}
			}

			if (command === null) return false;

			const coms = this.commands.get(command)!;

			const msgArg = message instanceof Message ? message : null;

			let permission;
			if (typeof message === "string") permission = 0; // 如果是文本调用，没上下文，默认0等级
			else permission = message.sender.permission; // 用用户权限等级

			// 同名指令可能各有不同的解析配置, 所以解析必须在循环内做;
			// 相同配置只解析一次(同一指令的别名共享一个配置对象)。
			const parsed = new Map<CommandParseOptions | undefined, CommandArgs>();

			for (let com of coms) {
				if ((com.permission || 0) > permission) {
					if (typeof message !== "string") message.reply(`当前权限不足: 目标指令所需权限等级为 ${com.permission || 0}, 而操作等级只有 ${permission}, 请尝试联系Bot管理员`);
					continue;
				}

				let params: CommandArgs;
				if (args) {
					params = args; // 显式传入的参数不做解析
				} else {
					const cached = parsed.get(com.parse);
					if (cached) {
						params = cached;
					} else {
						params = CommandParser.parse(text, {
							...(com.parse ?? {}),
							argStart: command.length, // 以命中的名字长度为准, 不用指令自己的 argStart
						});
						parsed.set(com.parse, params);
					}
				}

				// Hook 埋点: 指令执行之前, 可被服务插件取消(跳过该指令处理函数)
				if (this.hookBus?.dispatch("before.command.handle", { message: msgArg, command: com, args: params })) {
					continue;
				}
				try {
					let r = com.handler(msgArg, params);
					if (r instanceof Promise) r.catch(e => {
						logger.error(`Command execute error:`, e);
					});
				} catch (e) {
					logger.error(`Command execute error:`, e);
				}
			}

			return command;
		}
		return false;
	}

	/**
	 * 指令对象 -> 注册时实际建索引的名字快照
	 *
	 * 必须记住注册那一刻的名字, 不能事后读 `command.name`:
	 * 对象可能在注册后被改过(如 `["help","h"]` 改成 `["help"]`),
	 * 那时按当前 name 清理就摘不掉 `h`, 索引里会留下指向已失效名字的引用。
	 * 用 WeakMap 以免妨碍指令对象被回收。
	 */
	private readonly registeredNames = new WeakMap<Command, string[]>();

	/**
	 * 注册指令
	 *
	 * `command.name` 可以是字符串或字符串数组(别名), 每个名字都会建立一条索引,
	 * 共享同一个指令对象 —— 触发时按命中的那个名字执行一次。
	 * @param command 指令对象
	 */
	register(command: Command) {
		const names = commandNames(command);
		const previous = this.registeredNames.get(command) ?? [];

		// 以注册快照为准: 先把不再属于当前名字的旧索引摘掉。
		// 这也覆盖了 name 被改成空数组/空串的情况 —— 否则旧键会永久残留。
		for (const name of previous) {
			if (!names.includes(name)) this.detach(name, command);
		}

		if (names.length === 0) {
			logger.warn("注册指令失败: 指令名为空", command);
			this.registeredNames.delete(command);
			return;
		}

		for (const name of names) {
			// 已在快照里的名字保持原有位置: 重复 register 不改变同名的执行顺序
			if (previous.includes(name)) continue;

			let arr = this.commands.get(name);
			if (!arr) {
				arr = [];
				this.commands.set(name, arr);
			}
			if (!arr.includes(command)) arr.push(command);
		}

		// 记录实时快照(复制一份, 防止外部对原数组的后续修改影响我们)
		this.registeredNames.set(command, names.slice());
	}

	/**
	 * 移除指令
	 *
	 * 最后一个同名指令被移除后一并删掉该名字的键: 否则指令表里会留下空数组,
	 * exec 仍会“命中”这个名字(返回指令名却不调任何 handler), 把消息从
	 * 插件消息回调里吞掉 —— 全局指令表(服务插件)长期存活, 这种残留尤其明显。
	 */
	unregister(command: Command) {
		// 用注册快照而非当前 command.name: 注册后 name 可能已被改动,
		// 按当前名字清理会把旧别名(如 `h`)漏在索引里。
		const names = this.registeredNames.get(command);
		if (!names) return; // 未通过 register 登记过, 无需清理

		for (const name of names) this.detach(name, command);
		this.registeredNames.delete(command);
	}

	/**
	 * 从某个名字的索引里摘除指令对象; 该名字下没有指令了就连键一起删。
	 *
	 * 删掉空数组的意义见 `unregister` 的注释: 空数组仍会让 `exec` “命中”这个名字。
	 */
	private detach(name: string, command: Command) {
		const arr = this.commands.get(name);
		if (!arr) return; // 没数组的话跳过

		const idx = arr.indexOf(command);
		if (idx === -1) return; // 未注册过, 防止 splice(-1, 1) 误删末尾
		arr.splice(idx, 1);

		if (arr.length === 0) this.commands.delete(name);
	}
}