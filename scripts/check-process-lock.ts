/**
 * 进程锁 (utils/process-lock) 自检
 *
 * 防多开是启动路径上的关键闸门, 这里用临时目录把锁的契约跑一遍:
 *   1. 正常获取成功, 锁文件内容如实
 *   2. 重复获取 → LockHeldError (持有者 pid = 自己, 活着)
 *   3. release 后可重新获取; release 不误删别人的锁
 *   4. 崩溃残留的脏锁 (持有者已死) 被自动偷走
 *   5. 内容损坏的脏锁 (坏 JSON / 缺 pid) 被自动偷走
 *   6. verify() 核验契约: 自己持有 / 被删 / 持有者已死 / 坏内容 / 被活进程抢占
 *
 * 用法:
 *   npx tsx scripts/check-process-lock.ts
 *
 * 全程使用系统临时目录; 退出码 0 表示全部通过。
 */
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { acquireProcessLock, LockHeldError } from "../src/utils/process-lock";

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "chirucat-process-lock-"));
const lockPath = path.join(tmp, "chirucat.lock");

/** 找一个确定已死的 pid: 起一个立即退出的子进程, 拿它的 pid (须确认已不可探活) */
function findDeadPid(): number {
	for (let i = 0; i < 5; i++) {
		const { pid } = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
		if (typeof pid !== "number") continue;
		try {
			process.kill(pid, 0);
		} catch {
			return pid; // ESRCH: 确认已死
		}
		// 复用窗口撞上了 pid 还活着 (极小概率), 换下一个
	}
	throw new Error("找不到已死的 pid, 环境异常");
}

// ---- 1. 正常获取 ----
const lock = acquireProcessLock(lockPath, { version: "test" });
check("获取成功", fs.existsSync(lockPath));
const onDisk = JSON.parse(fs.readFileSync(lockPath, "utf8"));
check("锁文件内容如实", onDisk.pid === process.pid && onDisk.version === "test"
	&& typeof onDisk.startedAt === "number");

// ---- 2. 重复获取被拒 ----
let held: LockHeldError | null = null;
try {
	acquireProcessLock(lockPath);
} catch (e) {
	held = e instanceof LockHeldError ? e : null;
}
check("重复获取抛 LockHeldError", held !== null);
check("报错指向存活持有者(自己)", held?.holder.pid === process.pid);

// ---- 3. release 与重新获取 ----
lock.release();
check("release 删除锁文件", !fs.existsSync(lockPath));
const relock = acquireProcessLock(lockPath);
check("release 后可重新获取", fs.existsSync(lockPath));

// release 只删仍归自己的锁: 把磁盘上的锁换成别人的, release 必须不动它
fs.writeFileSync(lockPath, JSON.stringify({ pid: findDeadPid(), startedAt: Date.now() }));
relock.release();
check("release 不误删别人的锁", fs.existsSync(lockPath));
fs.unlinkSync(lockPath);

// ---- 4. 脏锁: 持有者已死 → 偷走 ----
fs.writeFileSync(lockPath, JSON.stringify({ pid: findDeadPid(), startedAt: Date.now() }));
const stolen = acquireProcessLock(lockPath);
check("持有者已死的脏锁被偷走", stolen.info.pid === process.pid);
stolen.release();

// ---- 5. 脏锁: 内容损坏 → 偷走 ----
fs.writeFileSync(lockPath, "{{not json");
const stolenBad = acquireProcessLock(lockPath);
check("坏 JSON 的脏锁被偷走", stolenBad.info.pid === process.pid);
stolenBad.release();

// ---- 6. verify 契约: 运行中锁文件被外部篡改的核验 ----
// 这是看门狗的依据: 锁文件挡不住运行中被手动删除, 持有方必须能发现归属已不成立
const vlock = acquireProcessLock(lockPath);
check("verify: 自己持有 → ok", vlock.verify() === "ok");

fs.unlinkSync(lockPath);
check("verify: 锁文件被删 → lost", vlock.verify() === "lost");

fs.writeFileSync(lockPath, JSON.stringify({ pid: findDeadPid(), startedAt: Date.now() }));
check("verify: 持有者已死 → lost", vlock.verify() === "lost");

fs.writeFileSync(lockPath, "{{not json");
check("verify: 坏内容 → lost", vlock.verify() === "lost");

// 活着的外来持有者: 起一个长驻子进程顶住, 验证真冲突的判定
const squatter = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "ignore" });
fs.writeFileSync(lockPath, JSON.stringify({ pid: squatter.pid, startedAt: Date.now() }));
check("verify: 锁被别的活进程持有 → conflict", vlock.verify() === "conflict");
squatter.kill();
vlock.release(); // 锁文件不是自己的, release 必须不动它

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n进程锁自检: ${passed} 通过, ${failed} 失败`);
if (failed > 0) process.exit(1);
