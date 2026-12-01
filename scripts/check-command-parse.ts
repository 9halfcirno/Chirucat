/**
 * CommandManager 参数解析配置检查: 验证 `Command.parse` 能按指令覆盖
 * `CommandParser` 的默认行为(number / string), 且不影响别名、同名多指令与
 * 显式传参的既有语义。
 *
 * 用法:
 *   npx tsx scripts/check-command-parse.ts
 *
 * 不启动 Core / Bot / WebUI, 全部在内存里跑; 退出码 0 表示全部通过。
 */
import { CommandManager } from "../src/command/manager";
import type { Command, CommandArgs } from "../src/command/types";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
	if (ok) {
		passed++;
		console.log(`  PASS  ${name}`);
	} else {
		failed++;
		console.log(`  FAIL  ${name}${detail ? `  →  ${detail}` : ""}`);
	}
}

/* ── 1. 默认行为不变 ─────────────────────────────────── */

console.log("默认解析");

{
	const cm = new CommandManager({});
	let args: CommandArgs = [];
	cm.register({ name: "echo", handler: (_m, a) => { args = a; } });

	cm.exec("echo 42 hello");
	check("默认把数字参数转为 number", args[0] === 42 && typeof args[0] === "number", JSON.stringify(args));
	check("默认保留非数字参数为 string", args[1] === "hello", JSON.stringify(args));
}

/* ── 2. parse: { number: false } ─────────────────────── */

console.log("关闭数字解析");

{
	const cm = new CommandManager({});
	let args: CommandArgs = [];
	cm.register({ name: "raw", parse: { number: false }, handler: (_m, a) => { args = a; } });

	cm.exec("raw 42 007 1.5 hello");
	check("所有参数保持 string", args.every(a => typeof a === "string"), JSON.stringify(args));
	check("数字字面量原样保留", args[0] === "42" && args[1] === "007" && args[2] === "1.5", JSON.stringify(args));
	check("单词参数不受影响", args[3] === "hello", JSON.stringify(args));
}

/* ── 3. parse: { string: false } ─────────────────────── */

console.log("关闭引号解析");

{
	const cm = new CommandManager({});
	let args: CommandArgs = [];
	cm.register({ name: "quoted", parse: { string: false }, handler: (_m, a) => { args = a; } });

	cm.exec('quoted "hello world"');
	check("关闭 string 后引号不再成组", args.length === 2 && args[0] === '"hello' && args[1] === 'world"', JSON.stringify(args));

	// 反斜杠也不再当转义符
	args = [];
	cm.exec("quoted a\\b");
	check("关闭 string 后反斜杠不再是转义符", args[0] === "a\\b", JSON.stringify(args));
}

/* ── 4. 与别名共存: argStart 按命中的名字长度算 ───────── */

console.log("别名 + 自定义解析");

{
	const cm = new CommandManager({});
	const got: Record<string, CommandArgs> = {};
	cm.register({
		name: ["cfg", "c"],
		parse: { number: false },
		handler: (_m, a) => { got.last = a; },
	});

	cm.exec("cfg 12 on");
	check("主名: 参数起步按主名长度", got.last?.[0] === "12" && got.last?.[1] === "on", JSON.stringify(got.last));

	cm.exec("c 12 off");
	check("短别名: 参数起步按别名长度, 不残留字符", got.last?.[0] === "12" && got.last?.[1] === "off", JSON.stringify(got.last));
	check("短别名: 参数个数正确", got.last?.length === 2, JSON.stringify(got.last));
}

/* ── 5. 同名指令各用各自的配置 ───────────────────────── */

console.log("同名指令不同配置");

{
	const cm = new CommandManager({});
	let lhs: CommandArgs = [];
	let rhs: CommandArgs = [];
	cm.register({ name: "dup", handler: (_m, a) => { lhs = a; } });
	cm.register({ name: "dup", parse: { number: false }, handler: (_m, a) => { rhs = a; } });

	cm.exec("dup 7");
	check("默认配置的指令拿到 number", lhs[0] === 7, JSON.stringify(lhs));
	check("自定义配置的指令拿到 string", rhs[0] === "7", JSON.stringify(rhs));
	check("两条指令都被执行", lhs.length === 1 && rhs.length === 1);
}

/* ── 6. 显式传参不解析 ───────────────────────────────── */

console.log("显式传参");

{
	const cm = new CommandManager({});
	let args: CommandArgs = [];
	cm.register({ name: "ex", parse: { number: false }, handler: (_m, a) => { args = a; } });

	cm.exec("ex", ["1", 2]);
	check("显式参数原样传入, 不被 parse 改写", args[0] === "1" && args[1] === 2, JSON.stringify(args));
}

/* ── 7. hook 收到的是该指令自己的解析结果 ─────────────── */

console.log("hook 参数一致");

{
	const { HookBus } = await import("../src/hooks/bus");
	const bus = new HookBus();
	const cm = new CommandManager({ hookBus: bus });
	const seen: CommandArgs[] = [];
	let handlerArgs: CommandArgs = [];

	bus.register("before.command.handle", ({ args }) => { seen.push(args as CommandArgs); });
	cm.register({ name: "h", parse: { number: false }, handler: (_m, a) => { handlerArgs = a; } });

	cm.exec("h 9");
	check("hook 与 handler 拿到同一份解析结果", seen[0] === handlerArgs && handlerArgs[0] === "9", JSON.stringify({ seen: seen[0], handlerArgs }));
}

/* ── 8. 空参数与边界 ─────────────────────────────────── */

console.log("边界");

{
	const cm = new CommandManager({});
	let args: CommandArgs | null = null;
	cm.register({ name: "n", parse: { number: false }, handler: (_m, a) => { args = a; } });

	cm.exec("n");
	check("无参数时得到空数组", Array.isArray(args) && args.length === 0, JSON.stringify(args));

	args = null;
	cm.exec("n   ");
	check("只有空白时得到空数组", Array.isArray(args) && args.length === 0, JSON.stringify(args));
}

console.log(`\n结果: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
