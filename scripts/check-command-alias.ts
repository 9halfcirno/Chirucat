/**
 * CommandManager 指令别名检查: 验证 `Command.name` 为数组时, 主名与各别名
 * 都能命中, 且注册/注销对每一条索引都生效。
 *
 * 用法:
 *   npx tsx scripts/check-command-alias.ts
 *
 * 不启动 Core / Bot / WebUI, 全部在内存里跑; 退出码 0 表示全部通过。
 */
import { CommandManager } from "../src/command/manager";
import type { Command } from "../src/command/types";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
	if (ok) {
		passed++;
		console.log(`  PASS  ${name}`);
	} else {
		failed++;
		console.log(`  FAIL  ${name}${detail ? `  → ${detail}` : ""}`);
	}
}

/* ── 1. 别名注册与命中 ───────────────────────────────── */

console.log("别名注册");

const cm = new CommandManager({ prefix: "/" });
let calls: string[] = [];
const cmd: Command = {
	// 重复的别名只应建立一条索引
	name: ["ping", "pong", "pong"],
	handler: (_msg, args) => { calls.push(`hit:${args.join(",")}`); },
};
cm.register(cmd);

check("别名数组按去重后的名字建索引", cm.commands.size === 2, [...cm.commands.keys()].join(","));

check("主名命中", cm.exec("ping 1 hi") === "ping");
check("主名 handler 只执行一次且参数正确", calls.join("|") === "hit:1,hi", calls.join("|"));

calls = [];
check("别名命中且返回命中的别名", cm.exec("pong 2") === "pong");
check("别名 handler 只执行一次", calls.join("|") === "hit:2", calls.join("|"));

/* ── 2. 注销清理所有别名索引 ─────────────────────────── */

console.log("别名注销");

calls = [];
cm.unregister(cmd);
check("注销后所有别名索引被清空", cm.commands.size === 0, [...cm.commands.keys()].join(","));
check("注销后主名不再命中", cm.exec("ping") === false);
check("注销后别名不再命中", cm.exec("pong") === false);
check("注销后 handler 未再被调用", calls.length === 0, calls.join("|"));

/* ── 3. 注册后 name 被外部改动 ──────────────────────────── */

console.log("注册后 name 变更");

// 3a. 改了 name 再 unregister: 按注册快照清理, 旧别名不能残留
const drift = new CommandManager({});
const driftCmd: Command = { name: ["help", "h"], handler: () => { } };
drift.register(driftCmd);
driftCmd.name = ["help"]; // 模拟注册后被外部改动
drift.unregister(driftCmd);
check("改 name 后 unregister 仍清掉旧别名索引", drift.commands.size === 0, [...drift.commands.keys()].join(","));
check("改 name 后 unregister, 旧别名不再命中", drift.exec("h") === false);

// 3b. 改了 name 后重新 register: 旧别名应被摘除, 主名不重复插入
const regrow = new CommandManager({});
const regrowCmd: Command = { name: ["help", "h"], handler: () => { } };
regrow.register(regrowCmd);
regrowCmd.name = ["help"];
regrow.register(regrowCmd);
check("重新 register 摘除不再声明的别名", !regrow.commands.has("h"), [...regrow.commands.keys()].join(","));
check("重新 register 后旧别名不再命中", regrow.exec("h") === false);
check("重新 register 后主名不重复建索引", regrow.commands.get("help")?.length === 1, String(regrow.commands.get("help")?.length));

// 3c. name 被改成空时, 重新 register 也要收干净
const emptied = new CommandManager({});
const emptiedCmd: Command = { name: ["x", "y"], handler: () => { } };
emptied.register(emptiedCmd);
emptiedCmd.name = [];
emptied.register(emptiedCmd);
check("name 改空后 register 清空全部索引", emptied.commands.size === 0, [...emptied.commands.keys()].join(","));

// 3d. 重复 register 同一对象: 幂等, 不改变同名的执行顺序
const idem = new CommandManager({});
let ia = 0, ib = 0;
const idemA: Command = { name: ["z", "zz"], handler: () => { ia++; } };
const idemB: Command = { name: "z", handler: () => { ib++; } };
idem.register(idemA);
idem.register(idemB);
idem.register(idemA); // 重复注册, 应无操作
idem.exec("z");
check("重复 register 不产生重复条目", idem.commands.get("z")?.length === 2, String(idem.commands.get("z")?.length));
check("重复 register 不改变执行次数", ia === 1 && ib === 1, `a=${ia} b=${ib}`);

// 3e. 多个指令共享别名时, 一个改名不影响另一个
const shared = new CommandManager({});
let sa = 0, sb = 0;
const shA: Command = { name: ["help", "h"], handler: () => { sa++; } };
const shB: Command = { name: ["h"], handler: () => { sb++; } };
shared.register(shA);
shared.register(shB);
shA.name = ["help"];
shared.register(shA);
shared.exec("h");
check("共享别名: 改名后另一个指令仍独占该别名", sa === 0 && sb === 1, `a=${sa} b=${sb}`);

/* ── 4. 空名与既有同名语义不受影响 ───────────────────── */

console.log("边界与兼容");

const empty = new CommandManager({});
empty.register({ name: [], handler: () => { } });
empty.register({ name: "", handler: () => { } });
check("空指令名不建立可命中的索引", empty.commands.size === 0 && empty.exec("") === false);

const multi = new CommandManager({});
let a = 0, b = 0;
const ca: Command = { name: ["hi", "hello"], handler: () => { a++; } };
const cb: Command = { name: "hi", handler: () => { b++; } };
multi.register(ca);
multi.register(cb);
multi.exec("hi");
check("同名多指令仍全部执行", a === 1 && b === 1, `a=${a} b=${b}`);

a = 0; b = 0;
multi.unregister(ca);
multi.exec("hello");
multi.exec("hi");
check("注销别名指令后, 另一同名指令仍保留", a === 0 && b === 1, `a=${a} b=${b}`);

console.log(`\n结果: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
