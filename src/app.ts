import path from "path";
import { Core } from "./core";
import Logger from "./utils/logger";
import { root } from "./utils/root";
import { readJSON } from "./utils/readJSON";
import type { CoreOption } from "./types";
import { buildWarning } from "./node-check";
import { ArgParseError, createParser, type ParseResult, type ValuesOf } from "./utils/cli";
import { features } from "./node-features";
import { acquireProcessLock, LockHeldError, type ProcessLock } from "./utils/process-lock";

const logger = new Logger("App");

/** 关闭核心的超时时间(ms):超过后视为关闭失败,强制退出 */
const CLOSE_TIMEOUT = 10_000;

let core: Core | null = null;
let exiting = false;

/** 进程锁文件位置 */
const LOCK_FILE = path.join(root, "data", "chirucat.lock");

/** 锁文件看门狗间隔(ms): 覆盖"运行中锁文件被外部删除"的场景 */
const LOCK_CHECK_INTERVAL = 5_000;

/**
 * 进程锁: 防多开
 */
let processLock: ProcessLock | null = null;
let lockWatchdog: NodeJS.Timeout | null = null;

/** 启动失败或退出时释放进程锁; 未持有则不动 */
function releaseProcessLock(): void {
	if (lockWatchdog) {
		clearInterval(lockWatchdog);
		lockWatchdog = null;
	}
	processLock?.release();
	processLock = null;
}

/** 写进锁文件的附加信息 */
function lockExtra(): Record<string, unknown> {
	return appVersion ? { version: appVersion } : {};
}

/**
 * 进程锁看门狗
 */
function startLockWatchdog(): void {
	if (lockWatchdog) return;
	lockWatchdog = setInterval(() => {
		if (exiting || !processLock) return;
		const state = processLock.verify();
		if (state === "ok") return;

		try {
			processLock = acquireProcessLock(LOCK_FILE, lockExtra());
			logger.warn(state === "conflict"
				? "进程锁曾被其他进程短暂持有, 已经拿回来啦~"
				: "进程锁文件丢失或被篡改, Chirucat 找了个新的");
		} catch (e) {
			if (e instanceof LockHeldError) {
				logger.error(
					`检测到另一个 Chirucat 实例 (pid=${e.holder.pid}, 启动于 ` +
					`${new Date(e.holder.startedAt).toLocaleString()}) 已持有进程锁 ` +
					"锁文件在运行中被外部删除后, 新进程抢到了锁。本进程主动退出让位, " +
					"避免并发或损坏文件",
				);
				void exit(0);
				return;
			}
			logger.error("进程锁核验/重建失败, 将在下个周期重试: ", e);
		}
	}, LOCK_CHECK_INTERVAL);
	lockWatchdog.unref(); // 只做核验, 不应阻止进程自然退出
}

/** 框架版本: 从 package.json 读一次, 启动横幅与进程锁共用 */
let appVersion = "";

/** 给异步操作加超时:超时后 reject,避免进程卡死 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(message)), ms);
		promise.then(
			(v) => { clearTimeout(timer); resolve(v); },
			(e) => { clearTimeout(timer); reject(e); },
		);
	});
}

/**
 * 启动或重启 Chirucat 核心
 *
 * 配置由 Core 在 init 时统一从设置域读取; options 只用于测试/嵌入式注入的
 * 显式覆盖(关掉 WebUI、统计或改服务状态文件路径), 正常启动不传。
 */
export async function startCore(options?: CoreOption): Promise<Core> {
	if (core && !core.disposed) {
		logger.log("核心已在运行中，将先停止当前核心...");
		await stopCore();
	}

	// 防多开: 抢进程锁(资源打开之前)。同进程已持有则跳过, 覆盖重启流程
	try {
		processLock ??= acquireProcessLock(LOCK_FILE, lockExtra());
	} catch (e) {
		if (e instanceof LockHeldError) logger.error(e.message);
		throw e;
	}
	startLockWatchdog();

	logger.log("正在启动 Chirucat 核心...");
	try {
		core = new Core(options);
		await core.init();
		logger.log("Chirucat 核心启动成功！");
		return core;
	} catch (e) {
		if (!(e instanceof LockHeldError)) logger.error("Chirucat 核心启动失败: ", e);
		// 启动失败时本进程没有在跑核心, 释放锁给下次启动留干净状态。
		// 半初始化残留(webui端口等)由 init 内部与 OS 兜底, 不在这里收拾
		releaseProcessLock();
		throw e;
	}
}

/**
 * 关闭当前运行中的 Chirucat 核心
 */
export async function stopCore(): Promise<void> {
	if (!core) return;
	if (core.disposed) {
		core = null;
		return;
	}

	logger.log("正在关闭 Chirucat 核心...");
	try {
		await withTimeout(core.close(), CLOSE_TIMEOUT, `关闭核心超时(${CLOSE_TIMEOUT}ms)`);
		logger.log("Chirucat 核心已关闭");
	} catch (e) {
		logger.error("关闭 Chirucat 核心时出错: ", e);
		throw e;
	} finally {
		core = null;
	}
}

/**
 * 统一的退出流程。
 */
async function exit(exitCode: number) {
	if (exiting) return;
	exiting = true;

	logger.log(`Chirucat 正在退出 (exitCode=${exitCode})`);

	try {
		await stopCore();
	} catch (e) {
		if (exitCode === 0) exitCode = 1; // 关闭失败视为异常退出
	}

	releaseProcessLock();

	logger.log("Chirucat 已退出");

	process.exitCode = exitCode;
	setTimeout(() => {
		logger.warn(`Chirucat 关闭超时, 强制退出`);
		process.exit(exitCode);
	}, 1000).unref();
}



const argsSchema = {
	'no-ver-check': { type: 'boolean', default: false, desc: "跳过 Node 版本检查, 以忽略警告的状态启动框架" },
	"help": { type: 'boolean', alias: 'h', desc: '显示帮助' },
} as const;
let args: ParseResult<ValuesOf<typeof argsSchema>>

const argsParser = createParser(argsSchema, { onWarn() { }, })
try {

	args = argsParser.parse(process.argv.slice(2));
} catch (e) {
	if (e instanceof ArgParseError) {
		logger.error(`[${e.code}] ${e.message}`);
		process.exit(1);
	}
	throw e;
}

if (args.values["help"] === true) { // 显式带help
	let h = argsParser.help();
	logger.log(`\n============ Chirucat Help ===============\n${h}`)
	process.exit(0);
}

const packageInfo = await readJSON(`${path.join(root, "package.json")}`);
if (typeof (packageInfo as { version?: unknown } | null)?.version === "string") {
	appVersion = (packageInfo as { version: string }).version;
}
logger.log(`Chirucat V${appVersion} =(^· ∨ <^)=`)


let verCheck;
const nodeVer = process.versions.node.replace(/-(.*)/, "");

if (args.values.noVerCheck !== true) {// 进入前进行版本检查

	verCheck = buildWarning(nodeVer, features);

	if (verCheck) {
		// error 级不满足时继续跑只会得到段错误或"看起来没在跑"的静默失败, 早退比晚退诚实
		if (verCheck.blocking) logger.error(`\n${verCheck.text}`);
		else logger.warn(`\n${verCheck.text}`);
	}

	if (verCheck?.blocking) {
		logger.error("Node 版本不满足框架必需特性, 已中止启动 (exit 1)");
		void exit(1);
	}
} else {
	logger.warn(`Node 版本预检查已被关闭, 当前为 Node v${nodeVer}, 框架可能会出现意料之外的行为`)
}

// 作为主入口文件运行时直接启动;
// 被其他模块 import 时不启动核心
if (import.meta.main && !verCheck?.blocking) {
	// 全局异常兜底
	process.on("unhandledRejection", (reason) => {
		logger.error("未捕获的 Promise 异常: ", reason);
		void exit(1);
	});

	process.on("uncaughtException", (e) => {
		logger.error("未捕获的异常: ", e);
		void exit(1);
	});

	// 进程退出信号注册
	process.once("SIGINT", () => void exit(0));
	process.once("SIGTERM", () => void exit(0));
	startCore().catch(async () => {
		await exit(1);
	});
}
