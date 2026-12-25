/**
 * 长任务指示器
 *
 * 供 callAPI / callServiceAPI 的 longTask 选项使用: 请求进行中时在右下角显示
 * 一个小圆环, 指针移到圆环上可展开任务名与状态 (进行中 / 已完成 / 失败);
 * 请求结束后状态保留几秒再滑出, 悬停期间暂停倒计时, 指针移开后重新计满。
 *
 * 指示器挂在 body 下独立的 #task-dock (不随 SPA 切页或页面重建而消失,
 * 也不进入 toast 容器), 因此耗时请求在用户切走页面、点了别的开关之后
 * 仍可观测。同 key 的任务复用同一条指示器, 重复点不会堆出一串圆环。
 *
 * 用法:
 *   import { startTask } from "./tasks.js";
 *   const task = startTask({ key: "bot:a:state", title: "正在启动 机器人A" });
 *   task.done();      // 成功
 *   task.fail(err);   // 失败, err 的 message 会显示在面板里
 */

/** 成功后默认停留时长 (ms) */
const DWELL_OK = 3000;

/** 失败后默认停留时长 (ms): 留足时间看清错误 */
const DWELL_FAIL = 5000;

/** 滑出过渡时长 (ms), 与 tasks.css 的 transition 时长保持一致 */
const EXIT_MS = 200;

/** 任务表: key -> entry; 同一 key 复用同一条指示器 */
const tasks = new Map();

/** 任务容器: 懒创建, 独立挂在 body 右下角 (不进入 toast 容器) */
let dock = null;
function getTaskDock() {
	if (!dock) {
		dock = document.createElement("div");
		dock.id = "task-dock";
		document.body.appendChild(dock);
	}
	return dock;
}

/** 调用方没给 key 时的自增序号 */
let seq = 0;

/**
 * 登记一条长任务
 *
 * @param {object} [spec]
 * @param {string} spec.title 任务名 (面板第一行)
 * @param {string} [spec.key] 去重用键; 同一 key 再次发起会复用同一条指示器
 * @param {number} [spec.dwell] 结束后停留时长 (ms), 不传则用默认值
 * @returns {{ element: HTMLElement, done: () => void, fail: (err?: unknown) => void }} 任务句柄
 */
export function startTask(spec = {}) {
	const title = spec.title ? String(spec.title) : "任务";
	const key = spec.key ? String(spec.key) : `task-${++seq}`;

	let entry = tasks.get(key);
	if (!entry) {
		entry = createEntry(key);
		tasks.set(key, entry);
	}
	entry.start(title, spec.dwell);
	return entry;
}

function createEntry(key) {
	const el = document.createElement("div");
	el.className = "task task-pending";
	el.dataset.taskKey = key;
	el.tabIndex = 0;
	el.setAttribute("role", "status");

	const ring = document.createElement("span");
	ring.className = "task-ring";
	ring.setAttribute("aria-hidden", "true");

	const pop = document.createElement("div");
	pop.className = "task-pop";
	pop.setAttribute("role", "tooltip");

	const titleEl = document.createElement("p");
	titleEl.className = "task-title";

	const stateEl = document.createElement("p");
	stateEl.className = "task-state";

	pop.append(titleEl, stateEl);
	el.append(ring, pop);
	getTaskDock().append(el);

	let status = "pending";
	let running = 0;          // 同一 key 正在跑的请求数, 全结束才结算
	let peeking = false;      // 指针悬停 / 键盘聚焦中
	let leaving = false;      // 已滑出, 等待移除
	let leaveGen = 0;         // 退出代次: start 会递增, 让已排队的移除回调作废
	let dwellOverride = null; // 调用方指定的停留时长
	let dwellMs = DWELL_OK;
	let timer = 0;

	const clearTimer = () => {
		if (timer) {
			clearTimeout(timer);
			timer = 0;
		}
	};

	/** 开始倒计时; 悬停期间不启动 (移开时按完整时长重置) */
	const arm = (ms) => {
		clearTimer();
		if (peeking) return;
		timer = setTimeout(dismiss, ms);
	};

	const dismiss = () => {
		clearTimer();
		if (leaving) return;
		leaving = true;
		const gen = ++leaveGen;
		el.classList.add("task-leave");
		setTimeout(() => {
			if (gen !== leaveGen) return; // 退出期间同 key 又被发起: 就地复活, 不移除
			el.remove();
			if (tasks.get(key) === api) tasks.delete(key);
		}, EXIT_MS);
	};

	const setStatus = (next, detail) => {
		status = next;
		el.classList.remove("task-pending", "task-ok", "task-fail");
		el.classList.add(`task-${next}`);

		const label = next === "ok"
			? "已完成"
			: next === "fail"
				? (detail ? `失败：${detail}` : "失败")
				: "进行中";
		stateEl.textContent = next === "pending" ? "进行中…" : label;
		el.setAttribute("aria-label", `${titleEl.textContent}：${label}`);
	};

	const start = (title, dwell) => {
		leaving = false;
		leaveGen++;
		running++;
		clearTimer();
		el.classList.remove("task-leave");
		titleEl.textContent = title;
		dwellOverride = Number.isFinite(dwell) ? dwell : null;
		dwellMs = dwellOverride ?? DWELL_OK;
		setStatus("pending");
	};

	const finish = (next, detail) => {
		if (status !== "pending") return; // 已结算, 忽略重复调用
		running = Math.max(0, running - 1);
		if (running > 0) return; // 同 key 还有请求在跑
		setStatus(next, detail);
		dwellMs = dwellOverride ?? (next === "ok" ? DWELL_OK : DWELL_FAIL);
		arm(dwellMs);
	};

	const peek = (on) => {
		if (peeking === on) return;
		peeking = on;
		el.classList.toggle("task-peek", on);
		if (on) clearTimer(); // 用户在看: 暂停倒计时
		else if (status !== "pending") arm(dwellMs); // 移开: 重置计时, 重新给足停留时间
	};

	el.addEventListener("mouseenter", () => peek(true));
	el.addEventListener("mouseleave", () => peek(false));
	el.addEventListener("focus", () => peek(true));
	el.addEventListener("blur", () => peek(false));

	const api = {
		element: el,
		start,
		done: () => finish("ok"),
		fail: (err) => {
			const message = err instanceof Error ? err.message : (err == null ? "" : String(err));
			finish("fail", message);
		},
	};
	return api;
}
