/**
 * 进程级锁: 防多开
 *
 * 机制: 锁文件用 'wx' 排他创建 —— 原子操作, 多个实例同时抢只有一个赢。文件里记录
 * 持有者 pid, 撞锁时探活: 对方活着就拒绝启动并报出对方信息; 对方已死(崩溃残留的
 * 脏锁)就偷走重抢。崩溃安全不依赖 close() 时删锁 —— 探活就是回收手段, 删锁只是
 * 卫生习惯。
 */

import fs from "fs";
import path from "path";

/** 锁文件内容: 持有者信息, 探活与报错提示都用它 */
export type LockInfo = {
	/** 持有者进程号 */
	pid: number;
	/** 持有者启动时刻 (ms 时间戳) */
	startedAt: number;
} & Record<string, unknown>;

/** 已有存活的持有者时抛出; message 面向用户直接可读, app 层原样展示即可 */
export class LockHeldError extends Error {
	readonly holder: LockInfo;

	constructor(holder: LockInfo) {
		super(
			`另一个实例正在运行 (pid=${holder.pid}, 启动于 ` +
			`${new Date(holder.startedAt).toLocaleString()}), Chirucat 已拒绝启动 ` +
			`如确认对方已退出, 删除锁文件后重试一下`,
		);
		this.name = "LockHeldError";
		this.holder = holder;
	}
}

/**
 * 探活: 信号 0 不发送任何信号, 只做存在性检查
 */
function isPidAlive(pid: number): boolean {
	// pid 是自己 → 一定活着。这一分支同时兜住 PID 复用的极端情况:
	// 上一个同号进程崩溃留下脏锁, 而本进程恰好复用了这个 pid
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		// EPERM: 进程存在但不归当前用户 (Windows 上常见), 仍视为活着;
		// 不区分的话会把别人的活进程误判成脏锁偷掉
		if ((e as NodeJS.ErrnoException).code === "EPERM") return true;
		return false; // ESRCH 及其它: 视为已死
	}
}

/**
 * 读锁文件; 读不到、坏 JSON、内容不完整一律视为脏锁 (返回 null)
 */
function readLockFile(lockPath: string): LockInfo | null {
	try {
		const info = JSON.parse(fs.readFileSync(lockPath, "utf8")) as LockInfo;
		if (typeof info?.pid !== "number") return null;
		return info;
	} catch {
		return null;
	}
}

/** 偷脏锁的重试上限。正常一次就成; 上限只防外部进程反复重建锁文件把循环拖死 */
const MAX_STEAL_ATTEMPTS = 3;

/**
 * verify() 的核验结果 —— 供看门狗判断锁归属是否仍然成立
 */
export type LockVerifyResult =
	| "ok"        // 锁文件在且归本进程
	| "lost"      // 被删/坏内容/归一个已死进程 → 可自愈重抢
	| "conflict"; // 归另一个活进程 → 双实例冲突, 持有者应让位

export type ProcessLock = {
	/** 锁文件路径 */
	readonly path: string;
	/** 本进程写入的持有者信息 */
	readonly info: LockInfo;
	/**
	 * 核验锁归属仍然成立
	 *
	 * 锁文件挡不住运行中被外部手动删除: 删掉之后新实例的 'wx' 创建会成功,
	 * 两个实例就静默双跑了。持有方必须周期性调用本方法发现这种篡改
	 * (见 app.ts 的看门狗), 不能只依赖启动时的那一次获取。
	 */
	verify(): LockVerifyResult;
	/** 释放锁: 仅当锁仍归自己时删除, 防止误删后来者的锁 */
	release(): void;
};

/**
 * 获取进程锁
 *
 * @param lockPath 锁文件路径 (父目录不存在会自动创建)
 * @param extra 附加信息 (框架版本等), 原样写进锁文件
 * @throws {LockHeldError} 已有存活的持有者
 */
export function acquireProcessLock(lockPath: string, extra?: Record<string, unknown>): ProcessLock {
	fs.mkdirSync(path.dirname(lockPath), { recursive: true });

	for (let attempt = 0; attempt < MAX_STEAL_ATTEMPTS; attempt++) {
		let fd: number;
		try {
			// 'wx' 排他创建是原子的: 多个实例(包括多个偷锁者)同时抢只有一个赢,
			// 输家拿到 EEXIST 后走探活流程, 天然无竞态
			fd = fs.openSync(lockPath, "wx");
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;

			const holder = readLockFile(lockPath);
			if (holder && isPidAlive(holder.pid)) {
				throw new LockHeldError(holder);
			}
			// 无锁文件 / 坏内容 / 持有者已死 → 脏锁, 偷走后重抢。
			// unlink 竞争失败(被别的偷锁者先删)不必理会, 直接重抢
			try { fs.unlinkSync(lockPath); } catch { /* 已被清理 */ }
			continue;
		}

		try {
			const info: LockInfo = { pid: process.pid, startedAt: Date.now(), ...extra };
			fs.writeFileSync(fd, JSON.stringify(info, null, "\t"));
			return {
				path: lockPath,
				info,
				verify(): LockVerifyResult {
					const current = readLockFile(lockPath);
					if (!current) return "lost"; // 被删/坏 JSON/缺 pid
					if (current.pid === process.pid) return "ok";
					// 文件里写着别人: 那人活着就是真冲突, 已死就是可偷回的脏锁
					return isPidAlive(current.pid) ? "conflict" : "lost";
				},
				release() {
					// 先校验再删: 锁被 PID 复用等极端路径写成了别人的, 不能动
					if (readLockFile(lockPath)?.pid !== process.pid) return;
					try { fs.unlinkSync(lockPath); } catch { /* 已被清理 */ }
				},
			};
		} finally {
			fs.closeSync(fd);
		}
	}

	throw new Error(`获取进程锁失败 (重试 ${MAX_STEAL_ATTEMPTS} 次仍冲突): ${lockPath}`);
}
