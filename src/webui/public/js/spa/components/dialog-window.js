import { createButton } from "./button.js";
import { createIconButton } from "./icon-button.js";

/** 可参与 Tab 顺序的元素选择器 */
const FOCUSABLE_SELECTOR = [
	"a[href]",
	"area[href]",
	"button:not([disabled])",
	"input:not([disabled]):not([type='hidden'])",
	"select:not([disabled])",
	"textarea:not([disabled])",
	"iframe",
	"audio[controls]",
	"video[controls]",
	"[contenteditable]:not([contenteditable='false'])",
	"[tabindex]:not([tabindex='-1'])",
].join(",");

/** 允许在弹窗打开期间继续持有焦点的外部浮层 (自绘下拉面板 / Toast) */
const ALLOWED_OUTSIDE_SELECTOR = ".config-select-panel, #toast-container, #task-dock";

/** 全局打开弹窗栈: 仅栈顶弹窗接管 Tab 焦点陷阱、focusin 拉回与 Esc 关闭 */
const dialogStack = [];
let listenersAttached = false;
let restoringFocus = false;
let titleSeq = 0;

function focusElement(el) {
	if (!el || typeof el.focus !== "function") return;
	restoringFocus = true;
	try {
		el.focus({ preventScroll: true });
	} catch {
		el.focus();
	} finally {
		restoringFocus = false;
	}
}

function isElementVisible(el) {
	if (!el || el.hidden) return false;
	if (el.closest?.("[hidden], [inert]")) return false;
	if (typeof getComputedStyle === "function") {
		const style = getComputedStyle(el);
		if (style.display === "none" || style.visibility === "hidden") return false;
	}
	if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) {
		return false;
	}
	return true;
}

function getFocusableElements(root) {
	const nodes = root?.querySelectorAll?.(FOCUSABLE_SELECTOR) ?? [];
	const out = [];
	for (const el of nodes) {
		if (el.disabled) continue;
		if (el.tabIndex < 0) continue;
		if (!isElementVisible(el)) continue;
		out.push(el);
	}
	return out;
}

function focusInitial(entry) {
	const auto = entry.win.querySelector?.("[autofocus]");
	if (auto && !auto.disabled && isElementVisible(auto)) {
		focusElement(auto);
		return;
	}
	// 优先落进内容区, 其次底部操作按钮, 再其次弹窗其余控件, 最后回退到弹窗容器自身
	// (避免内容为空/异步加载时把初始焦点高亮打在右上角图标按钮上)
	const target = (entry.innerDiv && getFocusableElements(entry.innerDiv)[0])
		?? (entry.footer && getFocusableElements(entry.footer)[0])
		?? getFocusableElements(entry.win)[0]
		?? entry.win;
	focusElement(target);
}

/** 清理已被外部直接 remove() 移出文档的弹窗项, 避免僵尸监听器锁死焦点 */
function pruneDisconnected() {
	for (let i = dialogStack.length - 1; i >= 0; i--) {
		const entry = dialogStack[i];
		if (entry.base.isConnected) continue;
		dialogStack.splice(i, 1);
		entry.stopWatchMount();
	}
	syncGlobalListeners();
}

function getTopDialog() {
	pruneDisconnected();
	return dialogStack[dialogStack.length - 1] ?? null;
}

function onGlobalKeydown(e) {
	const top = getTopDialog();
	if (!top) return;

	if (e.key === "Escape") {
		if (!top.cancelable || e.defaultPrevented) return;
		// 若弹窗内展开了挂在 body 下的自绘下拉面板, Esc 应先关闭下拉而不是整窗关闭
		if (document.querySelector?.(".config-select-panel")) return;
		e.preventDefault();
		top.close();
		return;
	}

	if (e.key !== "Tab" || e.defaultPrevented) return;

	const focusables = getFocusableElements(top.win);
	if (focusables.length === 0) {
		e.preventDefault();
		focusElement(top.win);
		return;
	}

	const first = focusables[0];
	const last = focusables[focusables.length - 1];
	const active = document.activeElement;
	const inside = Boolean(top.win.contains?.(active));

	if (!inside) {
		e.preventDefault();
		focusElement(e.shiftKey ? last : first);
		return;
	}

	if (e.shiftKey) {
		if (active === first || active === top.win) {
			e.preventDefault();
			focusElement(last);
		}
	} else if (active === last) {
		e.preventDefault();
		focusElement(first);
	}
}

function onGlobalFocusin(e) {
	if (restoringFocus) return;
	const top = getTopDialog();
	if (!top) return;

	const target = e.target;
	if (!target || top.win.contains?.(target)) return;
	if (target.closest?.(ALLOWED_OUTSIDE_SELECTOR)) return;

	focusInitial(top);
}

function syncGlobalListeners() {
	if (dialogStack.length > 0 && !listenersAttached) {
		document.addEventListener("keydown", onGlobalKeydown);
		document.addEventListener("focusin", onGlobalFocusin);
		listenersAttached = true;
	} else if (dialogStack.length === 0 && listenersAttached) {
		document.removeEventListener("keydown", onGlobalKeydown);
		document.removeEventListener("focusin", onGlobalFocusin);
		listenersAttached = false;
	}
}

/**
 * 
 * @param {string} title 
 * @param {string | HTMLElement} inner 
 * @param {{ name: string, onclick: (event: PointerEvent) => void, danger?: boolean }[]} btns 
 * @param {{ cancelable?: boolean, maximize?: boolean, onClose?: () => void }} [option] 设置窗口属性
 */
export function createDialogWindow(title, inner, btns, option = {}) {
	// 在同步阶段记录触发弹窗前的焦点, 避免调用方 append 后立即 focus 内部输入框导致丢失原焦点
	const opener = document.activeElement;
	const previousFocus = (
		opener
		&& opener !== document.body
		&& opener !== document.documentElement
		&& typeof opener.focus === "function"
	) ? opener : null;

	const base = document.createElement("div");
	base.classList.add("dialog-window-base");

	/**
	 * 关闭回调: 让内容自己收尾 (退订订阅、停定时器等)
	 *
	 * 只有"可关闭"的窗口才会有它 —— 关不掉的窗口谈不上收尾。
	 */
	let closed = false;
	let removed = false;
	let activated = false;
	let mountObserver = null;

	const stopWatchMount = () => {
		if (!mountObserver) return;
		mountObserver.disconnect();
		mountObserver = null;
	};

	const notifyClose = () => {
		if (closed) return;
		closed = true;
		try {
			option.onClose?.();
		} catch (err) {
			console.error("[SPA] 对话框关闭回调出错:", err);
		}
	};

	// 不用原生 <dialog>.showModal(): 它会把弹窗提升到 top layer 并令外部全部 inert,
	// 会遮住挂在 document.body 上的 toast、自绘下拉面板 (.config-select-panel) 与 tooltip。
	const win = document.createElement("div");
	win.classList.add("dialog-window");
	win.setAttribute("role", "dialog");
	win.setAttribute("aria-modal", "true");
	win.setAttribute("tabindex", "-1");
	base.append(win);

	const header = document.createElement("header");
	win.append(header);

	const titleSpan = document.createElement("span");
	titleSpan.classList.add("dialog-window-title");
	titleSpan.id = `dialog-window-title-${++titleSeq}`;
	titleSpan.innerHTML = title || "Dialog";
	header.append(titleSpan);
	win.setAttribute("aria-labelledby", titleSpan.id);

	let innerDiv = null;
	let footer = document.createElement("footer");

	const entry = {
		base,
		win,
		innerDiv: null,
		footer: null,
		cancelable: Boolean(option.cancelable),
		close: null,
		stopWatchMount,
	};

	const close = () => {
		if (removed) return;
		removed = true;
		stopWatchMount();

		const idx = dialogStack.indexOf(entry);
		const wasTop = idx >= 0 && idx === dialogStack.length - 1;
		if (idx >= 0) dialogStack.splice(idx, 1);
		syncGlobalListeners();

		base.remove();
		notifyClose();

		if (!wasTop) return;
		const nextTop = getTopDialog();
		if (previousFocus && previousFocus.isConnected) {
			// 若下层仍有弹窗, 仅当原触发者确实在下层弹窗内才归还焦点
			if (!nextTop || nextTop.win.contains?.(previousFocus)) {
				focusElement(previousFocus);
			} else {
				focusInitial(nextTop);
			}
		} else if (nextTop) {
			focusInitial(nextTop);
		}
	};
	entry.close = close;

	// 窗口尺寸
	if (option.maximize) { // 默认是正常
		const maxBtn = createIconButton("/img/icons/maximize.svg", () => {
			win.classList.add("maximize");
			maxBtn.style.display = "none";
			resBtn.style.removeProperty("display");
			// createIconButton 在执行 onclick 前会先禁用自身导致失焦, 这里把焦点转给还原按钮
			focusElement(resBtn);
		});
		maxBtn.title = "最大化";
		maxBtn.setAttribute("aria-label", "最大化");

		const resBtn = createIconButton("/img/icons/restore.svg", () => {
			win.classList.remove("maximize");
			resBtn.style.display = "none";
			maxBtn.style.removeProperty("display");
			focusElement(maxBtn);
		});
		resBtn.title = "还原";
		resBtn.setAttribute("aria-label", "还原");
		resBtn.style.display = "none";
		header.append(maxBtn, resBtn);
	}

	if (option.cancelable) {
		const clsBtn = createIconButton("/img/icons/cancel.svg", () => {
			close();
		});
		clsBtn.title = "关闭";
		clsBtn.setAttribute("aria-label", "关闭");
		header.append(clsBtn);

		// 暴露给外部编程式关闭 (如创建成功后关闭): 统一走 close 以出栈、恢复焦点并触发 onClose
		base.closeDialog = close;
	}

	if (inner) {
		innerDiv = document.createElement("div");
		innerDiv.classList.add("dialog-window-inner");
		if (typeof inner === "string") {
			innerDiv.innerHTML = inner;
		} else {
			innerDiv.append(inner);
		}
		win.append(innerDiv);
		entry.innerDiv = innerDiv;
	}

	if (Array.isArray(btns) && btns.length > 0) {
		const btnBar = document.createElement("div");
		btnBar.classList.add("dialog-window-btns");
		footer.append(btnBar);

		for (const btn of btns) {
			const btnEle = createButton(btn.name || "", btn.onclick || null);
			if (btn.danger) {
				btnEle.classList.add("danger");
			}
			btnBar.append(btnEle);
		}
	}

	if (footer.childElementCount > 0) {
		win.append(footer);
		entry.footer = footer;
	}

	const activate = () => {
		if (removed || activated || !base.isConnected) return;
		activated = true;
		stopWatchMount();

		dialogStack.push(entry);
		syncGlobalListeners();

		// 调用方若在 append 后已主动聚焦弹窗内控件, 不覆盖其焦点选择
		const active = document.activeElement;
		if (!active || !win.contains?.(active)) {
			focusInitial(entry);
		}
	};

	// 大多数调用方都是创建后立刻同步 append: 用微任务零延迟入栈;
	// 若微任务时仍未挂载 (异步插入), 则用一次性 MutationObserver 等待挂载后立即断开。
	queueMicrotask(() => {
		if (removed || activated) return;
		if (base.isConnected) {
			activate();
			return;
		}
		if (typeof MutationObserver === "function" && document.body) {
			mountObserver = new MutationObserver(() => {
				if (base.isConnected) activate();
			});
			mountObserver.observe(document.body, { childList: true, subtree: true });
		}
	});

	return base;
}