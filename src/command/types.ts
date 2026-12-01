import type { Message } from "../entity/message";
import type { HookBus } from "../hooks/bus";

export type Command = {
	/** 指令名，支持数组设置指令别名，取第一个为主指令 */
	name: string | string[];
	/** 指令处理 */
	handler: (message: Message | null, args: CommandArgs) => Promise<any> | any;

	/** 最低权限等级, 默认所有人可调用（0级） */
	permission?: number;

	/**
	 * 参数解析方式; 缺省按框架默认（数字转 number、解析引号字符串）。
	 * 需要原样拿到字符串参数时设 `{ number: false }`。
	 */
	parse?: CommandParseOptions;

	/** 额外数据, 为扩展地带 */
	[k: string]: any;
}


export type CommandManagerOption = {
	/** 指令前缀 */
	prefix?: string;
	/**
	 * Hook 总线, 用于在指令执行前分发 `before.command.handle`;
	 * 缺省不接入(全局指令表没有 Bot 维度, 暂不需要)。
	 */
	hookBus?: HookBus;
}

export type CommandParseConfig = {
	/**
	 * 参数开始的位置(用于跳过指令名的空格), 传0视为从第一个空格开始
	 */
	argStart?: number | void;
	/**
	 * 是否将数字参数转为number, 默认为true
	 */
	number?: boolean | void;
	/**
	 * 是否解析字符串(即引号包括的参数), 默认为true
	 */
	string?: boolean | void;
}

export type CommandArgs = Array<string | number>

/**
 * 指令可自定义的参数解析配置。
 *
 * 排除 `argStart`: 参数起点由框架按**实际命中的指令名长度**算出 ——
 * 同一指令的别名长短不一, 由使用方指定一定会错。
 */
export type CommandParseOptions = Omit<CommandParseConfig, "argStart">;