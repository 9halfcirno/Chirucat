/**
 * SPA 引擎冒烟测试 (Node, 无浏览器)
 *
 * 目标: 在没有浏览器的环境里跑通一级导航 (页面注册/注销/排序) 与二级菜单
 * (运行期增删改查) 的行为 —— 这部分逻辑全在前端 JS 里, 不测就只能靠手点。
 *
 * 做法: 下面有一个极简 DOM 桩 (只实现 SPA 用到的那一小撮 API: 元素/类名/
 * 子节点/事件/matchMedia/hash 路由)。装到 globalThis 后再动态 import 前端
 * 模块 —— tooltip.js 在模块顶层就会注册 window 监听, 所以必须先有桩。
 *
 * 服务插件注册的页面用 data: URL 当模块、插件自带的真实前端模块则靠
 * plugin-frontend-import-map.mjs 解析绝对路径 import, 因此"清单 → import →
 * 渲染"整条链路都在这里真跑一遍。
 *
 * 运行: node scripts/check-webui-spa.mjs  (或 npm run check:webui-spa)
 */
import { register } from "node:module";

// ==================== 极简 DOM 桩 ====================

class El {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.parent = null;
		this._classes = new Set();
		this._text = "";
		this._listeners = new Map();
		this._attrs = new Map();

		this.hidden = false;
		// 布局相关的量: 桩里全是固定值, 由用例按需改写
		this.offsetWidth = 0;
		this.offsetHeight = 0;
		this.clientWidth = 0;
		this.clientHeight = 0;
		this.scrollHeight = 0;

		this.style = { _props: new Map(), setProperty(k, v) { this._props.set(k, v); } };
		/* dataset 桩: 真实 DOM 里是 DOMStringMap, 这里只要能读写即可 */
		this.dataset = {};

		const self = this;
		this.classList = {
			add: (...names) => { for (const n of names) if (n) self._classes.add(n); },
			remove: (...names) => { for (const n of names) self._classes.delete(n); },
			contains: (n) => self._classes.has(n),
			toggle: (n, force) => {
				const on = force === undefined ? !self._classes.has(n) : Boolean(force);
				if (on) self._classes.add(n); else self._classes.delete(n);
				return on;
			},
		};
	}

	get className() { return [...this._classes].join(" "); }
	set className(value) {
		this._classes = new Set(String(value ?? "").split(/\s+/).filter(Boolean));
	}

	get textContent() {
		if (this.children.length === 0) return this._text;
		return this._text + this.children.map((c) => c.textContent).join("");
	}
	set textContent(value) {
		this._text = String(value ?? "");
		this._detachAll();
	}
	/* 桩里把 innerHTML 当纯文本处理 (够用: 只被 createButton 与示例内容用来写文字) */
	get innerHTML() { return this._text; }
	set innerHTML(value) { this.textContent = value; }

	appendChild(node) {
		/* DocumentFragment: 真实 DOM 里 append 会展开它的子节点, 而不是塞进一个节点 */
		if (node.tagName === "#FRAGMENT") {
			for (const child of [...node.children]) this.appendChild(child);
			node.children = [];
			return node;
		}
		node.parent = this;
		this.children.push(node);
		// 浏览器里外链资源是异步加载完再触发 load; 样式表加载靠它 resolve
		if (node.tagName === "LINK") setTimeout(() => node.fire("load"), 0);
		return node;
	}
	removeChild(node) {
		const at = this.children.indexOf(node);
		if (at >= 0) {
			this.children.splice(at, 1);
			node.parent = null;
		}
		return node;
	}
	get childElementCount() { return this.children.length; }
	append(...nodes) {
		for (const node of nodes) this.appendChild(node);
	}
	prepend(...nodes) {
		for (const node of nodes) node.parent = this;
		this.children.unshift(...nodes);
	}
	replaceChildren(...nodes) {
		this._detachAll();
		this.append(...nodes);
	}
	remove() {
		if (!this.parent) return;
		const at = this.parent.children.indexOf(this);
		if (at >= 0) this.parent.children.splice(at, 1);
		this.parent = null;
	}
	_detachAll() {
		for (const child of this.children) child.parent = null;
		this.children = [];
	}

	setAttribute(name, value) { this._attrs.set(name, String(value)); }
	getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }

	addEventListener(type, fn) {
		if (!this._listeners.has(type)) this._listeners.set(type, []);
		this._listeners.get(type).push(fn);
	}
	removeEventListener(type, fn) {
		const list = this._listeners.get(type) ?? [];
		const at = list.indexOf(fn);
		if (at >= 0) list.splice(at, 1);
	}
	/** 桩专用: 触发事件 (浏览器行为里由用户操作/浏览器调度触发) */
	fire(type, event = {}) {
		const e = { type, currentTarget: this, target: this, preventDefault() { }, ...event };
		// 两种注册方式都要照顾: onclick=... 与 addEventListener("click", ...)
		if (typeof this[`on${type}`] === "function") this[`on${type}`](e);
		for (const fn of [...(this._listeners.get(type) ?? [])]) fn(e);
		return e;
	}

	/** 桩专用: 点击并等待异步处理器跑完 (createButton 的 onclick 是异步的) */
	async click() {
		const e = { type: "click", currentTarget: this, target: this, preventDefault() { } };
		if (typeof this.onclick === "function") await this.onclick(e);
		for (const fn of [...(this._listeners.get("click") ?? [])]) await fn(e);
		await new Promise((r) => setTimeout(r, 0));
	}

	getBoundingClientRect() {
		return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	}

	/** 只支持最简单的选择器: ".class" / "tag", 以及空格分隔的后代选择器 */
	querySelector(selector) { return this._find(selector)[0] ?? null; }
	querySelectorAll(selector) { return this._find(selector); }
	_find(selector) {
		const parts = String(selector).trim().split(/\s+/);
		const last = parts[parts.length - 1];
		const match = (el, sel) => sel.startsWith(".")
			? el._classes.has(sel.slice(1))
			: el.tagName === sel.toUpperCase();
		const hasAncestor = (el, sel) => {
			for (let p = el.parent; p; p = p.parent) if (match(p, sel)) return true;
			return false;
		};

		const found = [];
		const walk = (el) => {
			for (const child of el.children) {
				if (match(child, last) && parts.slice(0, -1).every((sel) => hasAncestor(child, sel))) {
					found.push(child);
				}
				walk(child);
			}
		};
		walk(this);
		return found;
	}
}

const elements = new Map();
const hashChangeListeners = [];/** 浏览器里 hash 是地址栏的一部分; 赋值会异步派发 hashchange */
let hash = "";

const location = {
	pathname: "/",
	search: "",
	protocol: "http:",
	hostname: "localhost",
	port: "80",
	get hash() { return hash; },
	set hash(value) {
		const next = value === "" ? "" : (String(value).startsWith("#") ? String(value) : `#${value}`);
		if (next === hash) return;
		hash = next;
		setTimeout(() => { for (const fn of [...hashChangeListeners]) fn(); }, 0);
	},
};

const documentStub = {
	head: new El("head"),
	body: new El("body"),
	documentElement: { dataset: {} },
	createElement: (tag) => new El(tag),
	/* 图表组件用 SVG: 同一个 El 桩即可, 不需要真命名空间语义 */
	createElementNS: (_ns, tag) => new El(tag),
	/* DocumentFragment 桩: 只需能装子节点, 再整体 append 到真实容器 */
	createDocumentFragment: () => new El("#fragment"),
	getElementById: (id) => elements.get(id) ?? null,
	addEventListener: () => { },
	removeEventListener: () => { },
	querySelector: () => null,
};

const windowStub = {
	innerWidth: 1400,
	innerHeight: 900,
	addEventListener(type, fn) {
		if (type === "hashchange") hashChangeListeners.push(fn);
	},
	removeEventListener() { },
};

const historyStub = {
	// replaceState 只改地址栏, 不派发 hashchange (与浏览器一致)
	replaceState(_state, _title, url) {
		if (typeof url === "string" && url.startsWith("#")) hash = url;
		else if (typeof url === "string") hash = "";
	},
};

globalThis.window = windowStub;
globalThis.document = documentStub;
globalThis.location = location;
globalThis.history = historyStub;

/**
 * EventSource 桩: 只记录实例与监听器, 由用例手动 fire 事件。
 * Bot 日志页靠它建立 SSE 连接, 没有这个桩就没法验证 tag 与连接清理。
 */
const eventSources = [];
class EventSourceStub {
	constructor(url) {
		this.url = String(url);
		this.readyState = 0; // CONNECTING
		this.closed = false;
		this._listeners = new Map();
		eventSources.push(this);
	}
	addEventListener(type, fn) {
		if (!this._listeners.has(type)) this._listeners.set(type, []);
		this._listeners.get(type).push(fn);
	}
	removeEventListener(type, fn) {
		const list = this._listeners.get(type) ?? [];
		const at = list.indexOf(fn);
		if (at >= 0) list.splice(at, 1);
	}
	close() {
		this.closed = true;
		this.readyState = 2; // CLOSED
	}
	/** 桩专用: 触发一条 SSE 事件 */
	fire(type, event = {}) {
		this.readyState = 1; // OPEN
		const e = { type, currentTarget: this, target: this, ...event };
		for (const fn of [...(this._listeners.get(type) ?? [])]) fn(e);
	}
}
globalThis.EventSource = EventSourceStub;

// rAF 桩: 日志页靠它把一轮 SSE 推送批量写入 DOM
let rafSeq = 0;
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

/** ResizeObserver 桩: 图表只在尺寸变化时重绘, 测试里不需要真观测 */
globalThis.ResizeObserver = class {
	observe() { }
	unobserve() { }
	disconnect() { }
};

// matchMedia: 同一个查询返回同一个对象 (与浏览器一致), 用例可直接改它的 matches
const mediaQueries = new Map();
globalThis.matchMedia = (query) => {
	if (!mediaQueries.has(query)) {
		mediaQueries.set(query, { matches: false, addEventListener() { }, removeEventListener() { } });
	}
	return mediaQueries.get(query);
};
const NARROW = "(max-width: 768px)";
function setNarrow(matches) {
	globalThis.matchMedia(NARROW).matches = matches;
}

// 页面骨架: #main / #page-view / #activity-bar / #side-bar, 外加顶栏标题 #page-title
const main = new El("div");
main.clientHeight = 800;
const root = new El("div");
const nav = new El("nav");
const titleEl = new El("span");
const sideBar = new El("aside");
elements.set("main", main);
elements.set("page-view", root);
elements.set("activity-bar", nav);
elements.set("page-title", titleEl);
elements.set("side-bar", sideBar);

// ==================== 断言小工具 ====================

let failures = 0;
let checks = 0;

function ok(cond, name, detail = "") {
	checks++;
	if (cond) {
		console.log(`  \u2713 ${name}`);
		return true;
	}
	failures++;
	console.error(`  \u2717 ${name}${detail ? ` \u2014 ${detail}` : ""}`);
	return false;
}

function eq(actual, expected, name) {
	const a = JSON.stringify(actual);
	const b = JSON.stringify(expected);
	return ok(a === b, name, `实际 ${a}, 期望 ${b}`);
}

/** 等若干拍宏任务: hashchange / 遮罩 / 渲染都是异步的 */
async function settle(rounds = 5) {
	for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
}

function section(title) {
	console.log(`\n== ${title} ==`);
}

/** 活动栏按钮标题 (按显示顺序) */
function navTitles() {
	return nav.children.map((btn) => btn.getAttribute("aria-label"));
}
function navHas(title) {
	return navTitles().includes(title);
}
/** 二级菜单节点 (按显示顺序) */
function menuNodes() {
	return sideBar.querySelector(".spa-sidebar")?.children ?? [];
}
function menuTitles() {
	return menuNodes().map((n) => n.textContent);
}
function activeTitle() {
	const node = menuNodes().find((n) => n.classList.contains("active"));
	return node ? node.textContent : null;
}
/** 内容区 (二级菜单项内容的落点) 文本 */
function contentText() {
	return root.querySelector(".spa-sidebar-content")?.textContent ?? "";
}
/** 页面骨架文本 (页面自己渲染的, 不含二级菜单内容) */
function pageBone() {
	return root.querySelector(".bone")?.textContent ?? "";
}

function makePage(id, title, sidebar = [], log = []) {
	return {
		id,
		title,
		sidebar,
		render(container, app) {
			log.push(`render:${id}`);
			this.lastApp = app;
			// 骨架放在自己的子节点里: 页面容器末尾还会挂二级菜单的内容宿主
			const bone = document.createElement("div");
			bone.className = "bone";
			bone.textContent = `${title}-骨架`;
			container.appendChild(bone);
		},
		destroy() { log.push(`destroy:${id}`); },
	};
}

/** 造一个二级菜单项定义, 渲染时把自己的标题写进内容区 */
function menuItem(title, log = []) {
	return {
		title,
		render(container) {
			log.push(`item:${title}`);
			container.textContent = `内容:${title}`;
		},
	};
}

// ==================== 用例 ====================

const { createApp, getApp } = await import("../src/webui/public/js/spa/framework.js");
const { startServicePages } = await import("../src/webui/public/js/spa/service-pages.js");

// 插件前端模块按浏览器语义写绝对路径 import ("/js/spa/api.js"), Node 默认解析不了 ——
// 挂一个解析钩子, 于是"插件 public 下的真实模块"也能在无浏览器环境里 import 并渲染
register("./plugin-frontend-import-map.mjs", import.meta.url);

const log = [];
const app = createApp({ minLoadTime: 0, fadeMs: 0 });

section("未打开任何页面时的动态菜单操作");
ok(getApp() === app, "getApp() 返回刚创建的应用");
let threw = false;
try { app.sidebar.add({ title: "无主项" }); } catch { threw = true; }
ok(threw, "没有当前页面且未指定 page 时, add 明确报错");

section("启动前注册 + start(): 一级导航与声明式二级菜单");
app.register(makePage("home", "首页", [menuItem("概览", log), menuItem("明细", log)], log));
app.register(makePage("logs", "日志", ["分组", menuItem("全部", log)], log));
app.start();
await settle();

eq(navTitles(), ["首页", "日志"], "活动栏按注册顺序生成按钮");
eq(pageBone(), "首页-骨架", "启动后打开了第一个页面");
eq(titleEl.textContent, "首页", "顶栏标题显示当前页面名");
eq(app.sidebar.currentPageId(), "home", "当前页面 id 正确");
eq(menuTitles(), ["概览", "明细"], "声明式二级菜单已渲染");
eq(activeTitle(), "概览", "首个可点击项自动选中");
eq(contentText(), "内容:概览", "选中项的内容渲染进页面容器");
eq(sideBar.querySelectorAll(".spa-sidebar-label").length, 0, "home 页没有文本项");

section("运行期新增二级菜单 (当前页面)");
const dynamic = app.sidebar.add(menuItem("实时", log), { index: 1 });
eq(menuTitles(), ["概览", "实时", "明细"], "动态项插到指定位置");
eq(activeTitle(), "概览", "新增菜单不打断当前选中项");
ok(dynamic && typeof dynamic.id === "string", "add 返回带 id 的规范化项");

await app.sidebar.select("实时");
eq(contentText(), "内容:实时", "select 切换内容");
eq(activeTitle(), "实时", "select 更新选中态");
ok(log.includes("item:实时"), "切换确实重新渲染了内容");

section("运行期删除二级菜单");
eq(app.sidebar.remove("实时"), true, "remove 按 id 删除返回 true");
eq(menuTitles(), ["概览", "明细"], "删除后按钮列表立即更新");
eq(activeTitle(), "概览", "被删的正是选中项时, 就近改选第一个");
eq(contentText(), "内容:概览", "内容跟着换到新选中项");

eq(app.sidebar.remove("明细"), true, "remove 声明式项");
eq(menuTitles(), ["概览"], "声明式项也能删");
await app.navigate("logs", { push: false });
eq(titleEl.textContent, "日志", "切换页面时顶栏标题跟着改");
await app.navigate("home", { push: false });
eq(menuTitles(), ["概览"], "离开再回来, 被删的声明式项不会自己冒回来");
eq(app.sidebar.list().map((i) => i.title), ["概览"], "list() 与界面一致");

section("同 id 视为同一条菜单 (更新而不是重复)");
const before = menuTitles();
app.sidebar.add({ id: "概览", title: "总览", render: (el) => { el.textContent = "内容:总览"; } });
eq(menuTitles(), ["总览"], "同 id 的项就地更新 (数量不变)");
ok(before.length === 1, "更新前也只有一项");

section("文本项 (分组标题)");
app.sidebar.add("分组标题");
eq(menuTitles(), ["总览", "分组标题"], "字符串项作为文本项追加");
eq(sideBar.querySelectorAll(".spa-sidebar-label").length, 1, "文本项用的是 .spa-sidebar-label");
await app.sidebar.select("分组标题");
eq(activeTitle(), "总览", "文本项不可选中 (选中态不动)");

section("set() 整表替换 / reset() 回到声明式");
app.sidebar.set([menuItem("A", log), menuItem("B", log)]);
eq(menuTitles(), ["A", "B"], "set 替换掉整份菜单");
eq(contentText(), "内容:A", "set 之后自动选中第一项");
app.sidebar.reset();
eq(menuTitles(), ["概览", "明细"], "reset 丢掉全部动态状态, 回到页面声明的菜单 (抑制标记也一并清掉)");

section("给未打开的页面预埋菜单");
app.sidebar.add(menuItem("预埋", log), { page: "logs" });
eq(menuTitles(), ["概览", "明细"], "不是当前页面: 只记账, 不动当前界面");
await app.navigate("logs", { push: false });
eq(menuTitles(), ["分组", "全部", "预埋"], "打开该页面时预埋项一并渲染");
eq(app.sidebar.list({ page: "logs" }).map((i) => i.title), ["分组", "全部", "预埋"], "list({page}) 可跨页面查询");

section("start() 之后注册一级页面");
app.register(makePage("users", "用户", [menuItem("列表", log)], log));
await settle();
eq(navTitles(), ["首页", "日志", "用户"], "活动栏立即多出按钮");
eq(log.filter((l) => l === "render:users").length, 0, "新注册的页面不会自动抢当前页");
await app.navigate("users", { push: false });
eq(pageBone(), "用户-骨架", "新页面可正常打开");
eq(titleEl.textContent, "用户", "顶栏标题跟着打开的新页面");
eq(menuTitles(), ["列表"], "新页面的二级菜单正常");

section("update(): 改标题 / 调顺序");
app.update("users", { title: "用户管理" });
eq(navTitles(), ["首页", "日志", "用户管理"], "标题更新反映到活动栏");
eq(titleEl.textContent, "用户管理", "正在显示的页面改标题, 顶栏当场同步");
app.update("users", { index: 0 });
eq(navTitles(), ["用户管理", "首页", "日志"], "index 调整一级导航顺序");
eq(app.listPages().map((p) => p.id), ["users", "home", "logs"], "listPages() 顺序一致");
threw = false;
try { app.update("users", { id: "other" }); } catch { threw = true; }
ok(threw, "禁止通过 update 改页面 id");

section("页面模块没有 id 时, 菜单按注册 id 记账 (settings 页正是如此)");
// 设置页这类模块只声明 title/render/sidebar, 没有 id —— 记账必须用框架的注册 id
app.register({
	id: "modless",
	title: "无模块id",
	load: async () => ({
		default: {
			title: "无模块id",
			sidebar: [menuItem("甲", log)],
			render(container) {
				const bone = document.createElement("div");
				bone.className = "bone";
				bone.textContent = "无id-骨架";
				container.appendChild(bone);
			},
		},
	}),
});
await app.navigate("modless", { push: false });
eq(pageBone(), "无id-骨架", "页面正常打开");
eq(app.sidebar.currentPageId(), "modless", "当前页面记账用的是注册 id");
eq(menuTitles(), ["甲"], "声明式菜单正常渲染");
app.sidebar.add(menuItem("乙", log));
eq(menuTitles(), ["甲", "乙"], "动态菜单也能挂到这个页面上");
eq(app.sidebar.list({ page: "modless" }).map((i) => i.title), ["甲", "乙"], "list({page}) 认得这个页面");

section("深链先到 / 页面后注册");
location.hash = "#/late";
await settle();
eq(location.hash, "#/late", "未注册的深链不改写地址栏 (留给稍后注册的页面)");
eq(pageBone(), "用户-骨架", "先落到第一个页面 (此时 users 排在最前)");
app.register(makePage("late", "迟到", [menuItem("子项", log)], log));
await settle();
eq(pageBone(), "迟到-骨架", "页面注册上来后按 hash 自动打开");
eq(titleEl.textContent, "迟到", "深链补齐时顶栏标题也到位");
eq(navHas("迟到"), true, "活动栏也有它");

section("注销一级页面");
eq(app.unregister("users"), true, "unregister 返回 true");
eq(navHas("用户管理"), false, "非当前页面: 活动栏去掉按钮");
eq(app.unregister("users"), false, "重复注销返回 false");

eq(app.unregister("late"), true, "注销当前页面");
await settle();
// users 已在上面被注销, 剩下的第一个页面是 home
eq(pageBone(), "首页-骨架", "落到的确实是第一个页面 (home)");
eq(titleEl.textContent, "首页", "兜底导航时顶栏标题一并改掉");
eq(location.hash, "#/home", "地址栏改写为兜底页面 (不新增历史记录)");
eq(log.filter((l) => l === "destroy:late").length, 1, "被注销的页面收到了 destroy()");
eq(app.sidebar.list({ page: "late" }).length, 0, "被注销页面的动态菜单状态一并丢弃");

section("没有菜单项的页面 (nav-collapsed) 与运行期补菜单");
app.register(makePage("empty", "空页", [], log));
await app.navigate("empty", { push: false });
ok(documentStub.body.classList.contains("nav-collapsed"), "没有菜单项时侧栏整块隐藏");
const injected = app.sidebar.add(menuItem("事后", log));
ok(!documentStub.body.classList.contains("nav-collapsed"), "运行期补上菜单后侧栏重新出现");
eq(menuTitles(), ["事后"], "补上的项立即渲染");
eq(contentText(), "内容:事后", "并且自动选中渲染内容");
app.sidebar.remove(injected);
ok(documentStub.body.classList.contains("nav-collapsed"), "删光后又隐藏");
ok(!!sideBar.querySelector(".spa-sidebar"), "内容宿主仍在 (下次动态新增才有落点)");

section("TestLab 页面: 演示代码本身可用 (真页面 + 真按钮)");
const testPage = (await import("../src/webui/public/js/pages/test/index.js")).default;
app.register({ id: "test", title: "测试页面", load: async () => ({ default: testPage }) });
await app.navigate("test", { push: false });
eq(app.sidebar.currentPageId(), "test", "打开了测试页");
eq(app.sidebar.list({ page: "test" }).map((i) => i.title), ["项一", "项二", "测试", "项三"], "声明式菜单就位");

/** 按按钮文字找到页面里的那个按钮 (找不到就报错) */
function labButton(text) {
	const btn = root.querySelectorAll(".btn").find((b) => b.textContent === text);
	ok(!!btn, `找得到按钮「${text}」`);
	return btn;
}

await labButton("追加一项 (add)").click();
eq(app.sidebar.list({ page: "test" }).length, 5, "[追加一项]: 菜单多一项");
eq(activeTitle(), "动态项 1", "[追加一项]: 新项被自动选中");

await labButton("插到第 2 位 (index)").click();
eq(app.sidebar.list({ page: "test" })[1].title, "插队项 2", "[插到第 2 位]: 插到指定位置");

await labButton("加文本分组 (字符串项)").click();
const withLabel = app.sidebar.list({ page: "test" });
eq(withLabel[withLabel.length - 1].kind, "label", "[加文本分组]: 末尾是不可点的文本项");

await labButton("同 id 更新首项").click();
eq(app.sidebar.list({ page: "test" })[0].title, "项一*", "[同 id 更新首项]: 首项就地改名");

await labButton("set 整表替换").click();
eq(app.sidebar.list({ page: "test" }).map((i) => i.title), ["set 项 3", "set 里的文本项", "set 项 4"], "[set 整表替换]: 只剩 set 的三项");

await labButton("reset (回到声明式)").click();
eq(app.sidebar.list({ page: "test" }).map((i) => i.title), ["项一", "项二", "测试", "项三"], "[reset]: 动态项消失, 声明项回来 (改名也是动态的, 一并消失)");

await labButton("注册实验页").click();
ok(app.hasPage("lab-1"), "[注册实验页]: 页面注册成功");
ok(navHas("实验页 1"), "[注册实验页]: 活动栏多出按钮");
await labButton("改标题 (update)").click();
eq(app.getPage("lab-1").title, "实验页 1*", "[改标题]: update 生效");
await labButton("挪到第一位").click();
eq(app.listPages()[0].id, "lab-1", "[挪到第一位]: 顺序被调整");

// 进实验页: 内联页面自己挂菜单、自己注销自己
await app.navigate("lab-1", { push: false });
eq(app.sidebar.list({ page: "lab-1" }).map((i) => i.title), ["实验页自带的项"], "内联页面打开时渲染了自己的声明式菜单");
await labButton("给自己加一项二级菜单").click();
eq(app.sidebar.list({ page: "lab-1" }).map((i) => i.title), ["实验页自带的项", "实验页项 1"], "内联页面给自己 add 了菜单项");
eq(activeTitle(), "实验页项 1", "新项被自动选中");
await labButton("从本页注销自己").click();
await settle();
ok(!app.hasPage("lab-1"), "[从本页注销自己]: 页面已注销");
ok(!navHas("实验页 1*"), "活动栏按钮消失, 落到剩下的第一个页面");
eq(app.sidebar.list({ page: "lab-1" }).length, 0, "被注销页面的菜单表也清掉了");

await app.navigate("test", { push: false }); // 回到 TestLab 继续后面的用例
await labButton("给日志页预埋一项").click();
ok(app.sidebar.list({ page: "logs" }).some((i) => i.title.includes("预埋项")), "[给日志页预埋一项]: logs 页的菜单表多了它");
await labButton("查看日志页菜单 (list)").click();
await labButton("删掉日志页预埋项").click();
ok(!app.sidebar.list({ page: "logs" }).some((i) => i.title.includes("预埋项")), "[删掉日志页预埋项]: 又没了");

ok(root.querySelectorAll(".test-log-line").length > 0, "页面把调用记进了日志区");
eq(root.querySelectorAll(".test-snapshot li").length, app.sidebar.list({ page: "test" }).length, "页面的菜单快照与菜单表一致");
await labButton("清空日志").click();
eq(root.querySelectorAll(".test-log-line").length, 0, "[清空日志]: 日志区被清空");

section("服务插件页面: 清单对账 (新增 / 更新 / 停用注销 / 顺序)");

// 插件页面的模块用 data: URL 提供: Node 的 ESM 加载器支持 data: 导入, 于是
// "清单 → import 模块 → 渲染"整条链路都能在没有浏览器的环境里跑通
const dataModule = (source) => `data:text/javascript,${encodeURIComponent(source)}`;

const filterPageModule = dataModule(`
export default {
	render(container) { container.textContent = "黑白名单插件页"; },
};
`);
const filterMenuModule = dataModule(`
export default (container) => { container.textContent = "全局名单菜单内容"; };
`);
const earlyPageModule = dataModule(`
export default { render(container) { container.textContent = "靠前的插件页"; } };
`);
const botModule = dataModule(`
export default { render(container, bot) { container.textContent = "Bot 名单: " + bot.id; } };
`);

/** 服务端清单的替身 (核心可选页面与插件页面同一份清单) */
function pageViews(version, pages, corePages = []) {
	/* 版本号取核心页 key 的拼接长度: 条目增删/改名都会变, 且不必手写递增数 */
	const coreKey = corePages.map((view) => view.key).sort().join(",");
	return { version, corePagesVersion: coreKey.length, pages, corePages };
}

let payload = pageViews(1, []);
let fetchCount = 0;
globalThis.fetch = async (url) => {
	fetchCount++;
	const target = String(url);
	if (target.includes("/api/webui/page/get")) {
		return { ok: true, status: 200, json: async () => payload };
	}
	return { ok: false, status: 404, json: async () => ({ err: `unexpected url ${url}` }) };
};

// 锚点页面: 服务插件页面统一插在它之前 (app.js 里锚点是"插件"页)
app.register({ id: "plugins", title: "插件", icon: "/img/icons/plugin.svg", render(el) { el.textContent = "插件页"; } });

const serviceSync = startServicePages(app, { insertBefore: "plugins", pollMs: 0 });
await serviceSync.sync();
eq(fetchCount, 1, "启动时对账拉了一次清单(空清单)");
eq(serviceSync.appliedIds(), [], "空清单不注册任何页面");

const filterView = {
	key: "svc-chirucat-filter-global",
	scope: "app",
	service: "chirucat-filter",
	title: "黑白名单",
	icon: "/service/chirucat-filter/public/shield.svg?v=2",
	module: filterPageModule,
	styles: ["/service/chirucat-filter/public/filters.css?v=2"],
	order: 50,
	menu: [{ key: "global:全局名单", title: "全局名单", module: filterMenuModule, styles: [] }],
};
const earlyView = {
	key: "svc-demo-early",
	scope: "app",
	service: "demo",
	title: "靠前的插件页",
	icon: null,
	module: earlyPageModule,
	styles: [],
	order: 10,
	menu: [],
};
const botView = {
	key: "chirucat-filter-filter",
	scope: "bot",
	service: "chirucat-filter",
	title: "名单",
	icon: null,
	module: botModule,
	styles: [],
	order: 30,
	menu: [],
};

payload = pageViews(2, [earlyView, filterView, botView]);
await serviceSync.sync();

ok(app.hasPage("svc-chirucat-filter-global"), "插件页面被注册进一级导航");
ok(app.hasPage("svc-demo-early"), "第二个插件页面也注册了");
// 服务插件页面保持连续, 统一插在锚点页面("插件")之前, 内部按 order 升序
eq(navTitles().slice(-3), ["靠前的插件页", "黑白名单", "插件"], "服务插件页面按 order 插在锚点页面之前");
eq(navTitles().filter((t) => t === "插件").length, 1, "锚点页面本身没被顶掉");
eq(serviceSync.botPages().map((v) => v.title), ["名单"], "bot 作用域条目单独暴露给 Bot 窗口");
eq(serviceSync.appliedIds().sort(), ["svc-chirucat-filter-global", "svc-demo-early"], "appliedIds 与清单一致");
eq(app.getPage("svc-chirucat-filter-global").icon, "/service/chirucat-filter/public/shield.svg?v=2", "图标用服务端拼好的 URL");

// 打开插件页面: 模块被 import, 二级菜单渲染, 样式表被加载
await app.navigate("svc-chirucat-filter-global", { push: false });
eq(app.sidebar.list({ page: "svc-chirucat-filter-global" }).map((i) => i.title), ["全局名单"], "页面声明的二级菜单就位");
eq(contentText(), "全局名单菜单内容", "二级菜单项渲染了插件模块");
ok(documentStub.head.children.some((l) => String(l.href).includes("/service/chirucat-filter/public/filters.css")), "页面样式表已加载");

// 标题变化(同 id 的新定义) → update, 不重建页面对象
payload = pageViews(3, [{ ...earlyView }, { ...filterView, title: "过滤名单" }, botView]);
await serviceSync.sync();
ok(navHas("过滤名单") && !navHas("黑白名单"), "标题变化走 update");
eq(titleEl.textContent, "过滤名单", "当前服务页被改名, 顶栏当场同步");

// 停用当前页面: 注销 + 落到别的页面 + 提示
payload = pageViews(4, [earlyView, botView]);
await serviceSync.sync();
await settle(6); // 注销当前页会异步落到兜底页面
ok(!app.hasPage("svc-chirucat-filter-global"), "服务停用后页面被注销");
eq(app.sidebar.currentPageId(), "home", "当时正打开它: 已落到剩下的第一个页面");
const toasts = documentStub.body.querySelectorAll(".toast-msg");
ok(String(toasts[toasts.length - 1]?.textContent).includes("所属的服务已停用"), "并且提示了原因");

// 版本号没变: 不重复注册、不改动导航
payload = pageViews(5, [earlyView, filterView]);
await serviceSync.sync();
const orderAfter = app.listPages().map((p) => p.id).join(",");
const fetchBefore = fetchCount;
await serviceSync.sync();
eq(fetchCount, fetchBefore + 1, "版本没变也会拉一次清单(便宜)");
eq(app.listPages().map((p) => p.id).join(","), orderAfter, "版本没变时导航一动不动");
eq(serviceSync.appliedIds().length, 2, "也不重复注册");

// 回归: 强制对账(服务页/服务管理页每次操作都会强制拉一次)必须幂等
// 曾经的 bug: 目标下标按"锚点当前下标"算, 而它已经含了插进去的服务页面,
// 于是每次强制对账都把整块往后挪一格、下一次又挪回来 —— 按钮在锚点前后跳
await serviceSync.sync(true);
eq(app.listPages().map((p) => p.id).join(","), orderAfter, "强制对账一次后位置不动(不漂移)");
await serviceSync.sync(true);
eq(app.listPages().map((p) => p.id).join(","), orderAfter, "连续强制对账也稳定");
ok(
	app.listPages().findIndex((p) => p.id === "svc-chirucat-filter-global")
	< app.listPages().findIndex((p) => p.id === "plugins"),
	"服务插件页面始终在锚点页面之前",
);

// 新来的页面即使注册得更晚, 也要按 order 排到正确位置
const lateView = {
	key: "svc-demo-late",
	scope: "app",
	service: "demo",
	title: "最后来的插件页",
	icon: null,
	module: earlyPageModule,
	styles: [],
	order: 60,
	menu: [],
};
payload = pageViews(6, [earlyView, filterView, lateView]);
await serviceSync.sync();
eq(
	app.listPages().map((p) => p.id).slice(-4),
	["svc-demo-early", "svc-chirucat-filter-global", "svc-demo-late", "plugins"],
	"后注册的页面按 order 插进服务页段(而不是甩到末尾)",
);

section("filter 插件的真实前端模块 (迁移到 services/filter/public 之后仍可用)");

const filterGlobal = (await import("../services/filter/public/global.js")).default;
eq(typeof filterGlobal.render, "function", "public/global.js 导出可渲染的页面对象");

const filterHost = document.createElement("div");
filterGlobal.render(filterHost);
await settle(6);
ok(filterHost.textContent.includes("对所有 Bot 生效的全局名单"), "渲染出全局名单页的提示文案");
eq(filterHost.querySelectorAll(".filters-table").length, 2, "用户名单 / 会话名单两张表都建了出来");
eq(filterHost.querySelectorAll(".filters-error").length, 2, "接口不可用时把原因显示在表里(而不是崩掉)");
ok(filterHost.textContent.includes("判定模式"), "判定模式卡片与两块名单一起渲染");
ok(
	filterHost.textContent.includes("不参与判定"),
	"载入失败前按默认模式(black)给出说明文案",
);

const filterBot = (await import("../services/filter/public/bot.js")).default;
const filterBotHost = document.createElement("div");
filterBot.render(filterBotHost, { id: "bot-a", name: "机器人A" });
await settle(6);
ok(filterBotHost.textContent.includes("只对当前 Bot 生效"), "public/bot.js 渲染 Bot 私有名单视图");
eq(filterBotHost.querySelectorAll(".filters-table").length, 2, "Bot 视图同样建出两张表");

section("acceptor 插件的真实前端模块 (Bot 详情页)");

const acceptorPage = (await import("../services/acceptor/public/bot.js")).default;
eq(typeof acceptorPage.render, "function", "public/bot.js 导出可渲染的页面对象");

// 接口可用: 按快照画出表头、模式徽章与会话行
const realFetch = globalThis.fetch;
let requested = "";
const acceptorSnapshot = {
	enabled: true,
	dryRun: true,
	now: 1_000_000,
	windowMs: 60000,
	thresholds: {
		minSamples: 5,
		transferThreshold: 2,
		switchBackThreshold: 4,
		cooldownMs: 300000,
		relativeGap: 0.5,
		minAbsoluteGap: 3,
		absoluteGap: 5,
	},
	fastPath: { enabled: true, consecutive: 2, silenceMs: 15000 },
	sessions: [{
		unionId: "union-abcdef123456",
		acceptor: "qq",
		since: 940000,
		transfers: 1,
		cooldownRemainingMs: 120000,
		fastStreak: 1,
		scores: { onebot11: { transfer: 1, switchBack: 2 } },
		counts: { qq: 8, onebot11: 1 },
		mentions: { onebot11: 2 },
		lastProbeAt: { qq: 995000, onebot11: 980000 },
		adapters: ["onebot11", "qq"],
		members: [
			{ platform: "qq", type: "group", id: "123456" },
			{ platform: "onebot11", type: "group", id: "123456" },
		],
	}],
};

globalThis.fetch = async (url) => {
	requested = String(url);
	return { ok: true, status: 200, json: async () => acceptorSnapshot };
};

const acceptorHost = document.createElement("div");
acceptorPage.render(acceptorHost, { id: "bot-a", name: "机器人A" });
await settle(8);

eq(requested, "/service/chirucat-acceptor/api/acceptor_state", "页面只打本服务的端点");
ok(acceptorHost.textContent.includes("演练模式"), "演练模式徽章");
eq(acceptorHost.querySelectorAll("th").length, 6, "表头 6 列");
ok(acceptorHost.textContent.includes("群 123456 · onebot11"), "会话成员按平台分行");
ok(acceptorHost.textContent.includes("qq 8"), "窗口派发计数");
ok(acceptorHost.textContent.includes("onebot11 1(@2)"), "@ 计数单独显示");
ok(acceptorHost.textContent.includes("onebot11 转移 1/2 · 回切 2/4"), "证据进度带出阈值");
ok(acceptorHost.textContent.includes("剩余 2m"), "冷却剩余时间");
ok(acceptorHost.textContent.includes("@ 连击 1/2"), "快速通道连击");
eq(acceptorHost.querySelectorAll(".acceptor-cell-actions").length, 1, "每行有切换与清空");

// 接口不可用: 在表里说明原因, 而不是留一张空白
globalThis.fetch = async () => { throw new Error("offline"); };
const offlineHost = document.createElement("div");
acceptorPage.render(offlineHost, { id: "bot-a" });
await settle(8);
ok(offlineHost.textContent.includes("读取受理人状态失败"), "接口不可用时在表里说明原因");

// 静默会话: 窗口内没有计数, 但保留受理人与历史时刻
const quietSnapshot = {
	...acceptorSnapshot,
	sessions: [{
		...acceptorSnapshot.sessions[0],
		counts: {},
		mentions: {},
		lastProbeAt: { qq: 700000, onebot11: 690000 },
		fastStreak: 0,
		scores: {},
		cooldownRemainingMs: 0,
	}],
};
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => quietSnapshot });
const quietHost = document.createElement("div");
acceptorPage.render(quietHost, { id: "bot-a" });
await settle(8);
ok(!quietHost.textContent.includes("窗口内无派发"), "静默会话不再只说一句“无派发”");
ok(quietHost.textContent.includes("上次 5m 前"), "静默会话显示上次派发多久前");
ok(quietHost.querySelectorAll(".quiet").length === 2, "两个历史适配器都列了出来",
	String(quietHost.querySelectorAll(".quiet").length));
eq(quietHost.querySelectorAll(".acceptor-cell-actions").length, 1, "静默会话仍可手工切换");

// 分页: 一次只画一页, 总数按 page.total 显示 (上千个群不能全变成 DOM)
const manySessions = Array.from({ length: 20 }, (_, index) => ({
	...acceptorSnapshot.sessions[0],
	unionId: `union-page-${String(index).padStart(2, "0")}`,
	members: [{ platform: "qq", type: "group", id: `page-${index}` }],
}));
const pagedSnapshot = {
	...acceptorSnapshot,
	page: { query: "", offset: 0, limit: 20, total: 137 },
	sessions: manySessions,
};

let lastRequest = null;
let requestCount = 0;
globalThis.fetch = async (url, options) => {
	requestCount++;
	lastRequest = JSON.parse(options?.body ?? "{}");
	return { ok: true, status: 200, json: async () => pagedSnapshot };
};

const pagedHost = document.createElement("div");
acceptorPage.render(pagedHost, { id: "bot-a" });
await settle(8);

eq(lastRequest?.action, "state", "首屏拉一次状态");
eq(lastRequest?.limit, 20, "请求带上每页条数");
eq(lastRequest?.offset, 0, "首屏从第一页开始");
ok(pagedHost.textContent.includes("共 137 个会话"), "显示总数");
ok(pagedHost.textContent.includes("第 1 / 7 页"), "按 offset/limit 算出页码");
eq(pagedHost.querySelectorAll(".acceptor-cell-actions").length, 20, "只画当前页那 20 行");

// “下一页”按 limit 步进, 并把当前位置带进请求
const nextButton = pagedHost.querySelectorAll("button").find(btn =>
	String(btn.textContent).includes("下一页"));
ok(!!nextButton, "有“下一页”按钮");
await nextButton.click();
await settle(8);
eq(lastRequest?.offset, 20, "下一页按 limit 步进");

// 搜索无命中: 文案要区分“没有会话”与“搜索没命中”
globalThis.fetch = async (url, options) => {
	lastRequest = JSON.parse(options?.body ?? "{}");
	return {
		ok: true,
		status: 200,
		json: async () => ({ ...pagedSnapshot, page: { query: "zzz", offset: 0, limit: 20, total: 0 }, sessions: [] }),
	};
};
const emptyHost = document.createElement("div");
acceptorPage.render(emptyHost, { id: "bot-a" });
await settle(8);
ok(emptyHost.textContent.includes("没有会话匹配"), "搜索无命中时给出不同文案");
ok(!emptyHost.textContent.includes("还没有参与判定的逻辑会话"), "不会误报成“没有任何会话”");

// 越界 offset: 服务端夹回最后一页, 页面跟着同步 (而不是报错或空白)
globalThis.fetch = async (url, options) => {
	lastRequest = JSON.parse(options?.body ?? "{}");
	return {
		ok: true,
		status: 200,
		json: async () => ({ ...pagedSnapshot, page: { query: "", offset: 120, limit: 20, total: 137 } }),
	};
};
const clampedHost = document.createElement("div");
acceptorPage.render(clampedHost, { id: "bot-a" });
await settle(8);
ok(clampedHost.textContent.includes("第 7 / 7 页"), "被夹到最后一页后页码跟着变");

// 最末一页时“下一页”应该被禁掉
const lastPageSnapshot = { ...pagedSnapshot, page: { query: "", offset: 120, limit: 20, total: 137 } };
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => lastPageSnapshot });
const lastPageHost = document.createElement("div");
acceptorPage.render(lastPageHost, { id: "bot-a" });
await settle(8);
const lastNext = lastPageHost.querySelectorAll("button").find(btn =>
	String(btn.textContent).includes("下一页"));
const lastPrev = lastPageHost.querySelectorAll("button").find(btn =>
	String(btn.textContent).includes("上一页"));
ok(lastNext?.classList?.contains("acceptor-disabled") === true, "最后一页时“下一页”被标为不可用");
ok(lastPrev?.classList?.contains("acceptor-disabled") !== true, "最后一页时“上一页”仍可用");

// 已禁用的“下一页”不会白跑一次请求
const requestsBefore = requestCount;
await lastNext.click();
await settle(4);
eq(requestCount, requestsBefore, "越界时不会发出请求");

globalThis.fetch = realFetch;

section("Bot 详情窗口: 服务插件页面的挂载与实时消失");

const { createBotContent } = await import("../src/webui/public/js/pages/bots/bot-content.js");

// 核心可选页的 bot 条目 (与后端 page/get 返回的形状一致: 统计页是可选模块)
const coreBotStats = {
	key: "bot-stats",
	scope: "bot",
	title: "统计",
	icon: "/img/icons/stats.svg",
	module: "/js/pages/bots/bot-pages/stats.js",
	// 刻意不写 styles: 验证窗口能靠模块自身的 styles 声明把样式挂上
	// (之前就是清单条目漏了 styles, 统计页变成裸样式)
	order: 40,
	menu: [],
};

payload = pageViews(7, [filterView, botView], [coreBotStats]);
await serviceSync.sync();
eq(serviceSync.botPages().map((v) => v.title), ["名单", "统计"], "清单里有 bot 作用域页面 (服务插件 + 核心可选)");

const botContent = createBotContent({ id: "bot-a", name: "机器人A" });
documentStub.body.appendChild(botContent);
await settle(12);

const botNav = () => botContent.querySelector(".bot-nav");
const botMain = () => botContent.querySelector(".bot-main");
eq(botNav().children.map((b) => b.getAttribute("aria-label")), ["信息", "插件", "日志", "名单", "统计", "设置"], "核心子页 + 插件页按 order 合并排序");
eq(botMain().textContent.includes("bot-a"), true, "默认打开第一项(信息)");

await botNav().children[3].click();
await settle(4);
eq(botMain().textContent, "Bot 名单: bot-a", "插件页面拿到当前 Bot 并渲染");

// 服务停用: 已经打开的窗口里那一项当场消失, 并落到第一项
payload = pageViews(8, [filterView], [coreBotStats]);
await serviceSync.sync();
await settle(4);
eq(botNav().children.map((b) => b.getAttribute("aria-label")), ["信息", "插件", "日志", "统计", "设置"], "停用后该项从窗口里消失, 核心可选页仍在");
eq(botMain().textContent.includes("bot-a"), true, "停在它上面时落到第一项");

// 统计模块停用: 清单里不再有 scope: "bot" 的核心条目, 窗口入口一并消失
payload = pageViews(9, [filterView], []);
await serviceSync.sync();
await settle(4);
eq(botNav().children.map((b) => b.getAttribute("aria-label")), ["信息", "插件", "日志", "设置"], "统计模块停用后窗口里的统计入口也消失");

// 窗口关闭后不再响应清单变化
botContent.disposeBotContent();
payload = pageViews(10, [filterView, botView], [coreBotStats]);
await serviceSync.sync();
await settle(3);
eq(botNav().children.length, 4, "关闭后的窗口不再被清单变化驱动");

section("Bot 信息页: 运行态 / 启停按钮 / 适配器 / 基础信息");

// 接口可用时: bot/get 给实时运行态、目录与启动时间, plugin/scan 给适配器与普通插件。
// botRunning 由启停接口改写, 用来验证工具栏点击后页面确实重新对齐。
let botRunning = true;
let lastStateRequest = null;
const BOT_STARTED_AT = 1_700_000_000_000;

globalThis.fetch = async (url, options) => {
	const target = String(url);
	if (target.endsWith("/api/bot/get")) {
		return {
			ok: true,
			status: 200,
			json: async () => ({
				id: "bot-a",
				name: "机器人A",
				path: "C:\\Projects\\Chirucat\\bots\\bot-a",
				running: botRunning,
				runningTime: botRunning ? 3_725_000 : null,
				startedAt: botRunning ? BOT_STARTED_AT : null,
				state: { enable: true, enabledPlugins: [] },
			}),
		};
	}
	if (target.endsWith("/api/bot/state/update")) {
		lastStateRequest = JSON.parse(options?.body ?? "{}");
		botRunning = lastStateRequest.state === true;
		return { ok: true, status: 200, json: async () => ({ success: true, state: botRunning }) };
	}
	if (target.endsWith("/api/bot/plugin/scan")) {
		return {
			ok: true,
			status: 200,
			json: async () => ({
				running: botRunning,
				plugins: {
					global: [
						{ id: "adapter-onebot", name: "OneBot", type: "adapter", status: "enabled" },
					],
					bot: [
						{ id: "adapter-qq", name: "QQ", type: "adapter", status: "disabled" },
						{ id: "plugin-echo", name: "回声", type: "normal", status: "enabled" },
						{ id: "plugin-timer", name: "定时", type: "normal", status: "enabled" },
						{ id: "plugin-lottery", name: "抽签", type: "normal", status: "disabled" },
					],
				},
			}),
		};
	}
	return { ok: false, status: 404, json: async () => ({ err: `unexpected url ${url}` }) };
};

const infoContent = createBotContent({ id: "bot-a", name: "机器人A" });
documentStub.body.appendChild(infoContent);
await settle(12);

const infoMain = infoContent.querySelector(".bot-main");
eq(infoMain.querySelector(".bot-info-name").textContent, "机器人A", "信息页显示 Bot 名称");
eq(infoMain.querySelector(".bot-info-id").textContent, "bot-a", "名称右侧显示 Bot ID");
eq(infoMain.querySelector(".bot-info-state").textContent, "运行中", "运行态来自 running 字段");
ok(infoMain.querySelector(".bot-info-uptime-value").textContent.includes("1小时 2分"), "运行时长按 runningTime 本地换算");

const adapterChips = infoMain.querySelectorAll(".bot-adapter-chip");
eq(adapterChips.length, 2, "列出全部适配器");
ok(adapterChips.some((chip) => chip.textContent.includes("OneBot")), "启用中的适配器在列表里");
ok(adapterChips.some((chip) => chip.textContent.includes("QQ")), "未启用的适配器也列出");
ok(infoMain.textContent.includes("已装载 2 个 · 未启用 1 个"), "普通插件按装载数 / 总数统计");

// 工具栏与基础信息
eq(infoMain.querySelector(".bot-info-toggle").textContent, "停止 Bot", "运行中时启停按钮给出停止");
ok(
	infoMain.querySelector(".bot-info-toggle").parent.classList.contains("bot-info-runtime"),
	"启停按钮位于运行状态行内 (不单独占一行)",
);
const metaValues = infoMain.querySelectorAll(".bot-info-kv-value");
eq(metaValues.length, 2, "基础信息有目录与启动时间两行");
ok(metaValues[0].textContent.includes("bots\\bot-a"), "基础信息展示 Bot 目录");
ok(metaValues[1].textContent.startsWith("2023-11-1"), "基础信息展示启动时间");

// 点击工具栏: 发出停止请求, 页面按新运行态重新对齐
await infoMain.querySelector(".bot-info-toggle").click();
await settle(12);
eq(lastStateRequest?.state, false, "点击启停按钮发出停止请求");
eq(infoMain.querySelector(".bot-info-toggle").textContent, "启动 Bot", "停止后按钮改为启动");
eq(infoMain.querySelector(".bot-info-state").textContent, "已停止", "状态胶囊跟着变为已停止");
eq(metaValues[1].textContent, "—", "未运行时启动时间留空");

infoContent.disposeBotContent();
globalThis.fetch = realFetch;

section("Bot 日志页: 只订阅本 Bot 的 tag");

const logContent = createBotContent({ id: "bot-a", name: "机器人A" });
documentStub.body.appendChild(logContent);
await settle(12);

const logNav = logContent.querySelector(".bot-nav");
// 第 3 项是日志 (信息 / 插件 / 日志 / 设置)
await logNav.children[2].click();
await settle(4);

const logSource = eventSources[eventSources.length - 1];
ok(logSource instanceof EventSourceStub, "打开日志页时建立了 SSE 连接");
eq(logSource.url, "/api/log/stream?tag=bot-a", "连接地址只带当前 Bot 的 tag");

logSource.fire("open");
logSource.fire("log", {
	data: JSON.stringify({ time: "2026-11-11 10:00:00", level: "info", name: "Bot bot-a", tag: "bot-a", message: "启动成功" }),
});
logSource.fire("log", {
	data: JSON.stringify({ time: "2026-11-11 10:00:01", level: "debug", name: "Bot bot-a", tag: "bot-a", message: "调试信息" }),
});
await settle(4);

const logMain = logContent.querySelector(".bot-main");
eq(logMain.querySelectorAll(".log-line").length, 2, "两条日志都渲染出来");
ok(logMain.textContent.includes("启动成功"), "日志文本来自 SSE 推送");
ok(logMain.textContent.includes("[INFO]"), "行内保留等级标记");

// 切走: 上一页的 SSE 必须被关掉, 否则每切一次就多一条连接
await logNav.children[0].click();
await settle(4);
eq(logSource.closed, true, "切页后关闭了上一页的 SSE 连接");

// 每个 Bot 用自己的 tag; 关窗时同样收尾
const logContentB = createBotContent({ id: "bot-b", name: "机器人B" });
documentStub.body.appendChild(logContentB);
await settle(12);
await logContentB.querySelector(".bot-nav").children[2].click();
await settle(4);

const logSourceB = eventSources[eventSources.length - 1];
eq(logSourceB.url, "/api/log/stream?tag=bot-b", "不同 Bot 订阅各自的 tag");
logContentB.disposeBotContent();
eq(logSourceB.closed, true, "关窗时关闭 SSE 连接");

logContent.disposeBotContent();

section("Bot 统计页: 查询范围限定在当前 Bot");

const statsBodies = [];
const okPayload = (payload) => ({ ok: true, status: 200, json: async () => payload });

globalThis.fetch = async (url, options) => {
	const target = String(url);
	const body = JSON.parse(options?.body ?? "{}");

	if (target.endsWith("/api/stats/get")) {
		statsBodies.push(body);
		if (body.target === "summary") {
			return okPayload({
				summary: { total: 42, sent: 7, users: 5, sessions: 3, images: 2, commands: 1, partial: false },
			});
		}
		if (body.target === "timeline") {
			return okPayload({ timeline: [{ time: Date.now() - 3_600_000, count: 9, sent: 3 }] });
		}
		if (body.target === "rank") {
			return okPayload({ by: "platform", rank: [{ id: "qq", count: 20 }] });
		}
		return okPayload({ commands: [{ id: "/ping", count: 4 }] });
	}
	if (target.endsWith("/api/bot/get")) {
		return okPayload({
			id: "bot-a", name: "机器人A", path: "C:\\bots\\bot-a",
			running: true, runningTime: 1000, startedAt: Date.now() - 1000,
			state: { enable: true, enabledPlugins: [] },
		});
	}
	if (target.endsWith("/api/bot/plugin/scan")) {
		return okPayload({ running: true, plugins: { global: [], bot: [] } });
	}
	return { ok: false, status: 404, json: async () => ({ err: `unexpected url ${url}` }) };
};

const statsContent = createBotContent({ id: "bot-a", name: "机器人A" });
documentStub.body.appendChild(statsContent);
await settle(12);

// 按标题定位统计页 (服务插件页也会插到列表里, 下标不可靠)
const statsNav = statsContent.querySelector(".bot-nav");
const statsBtn = statsNav.children.find((b) => b.getAttribute("aria-label") === "统计");
ok(!!statsBtn, "信息窗里有统计子页");
await statsBtn.click();
await settle(12);

ok(statsBodies.length > 0, "打开统计页时发起了统计查询");
ok(statsBodies.every((b) => b.bot === "bot-a"), "每次统计查询都带上当前 Bot");
ok(statsBodies.some((b) => b.target === "summary"), "查询了概览");
ok(statsBodies.some((b) => b.target === "timeline"), "查询了趋势");
ok(
	statsBodies.filter((b) => b.target === "rank").every((b) => b.by === "platform"),
	"占比查询用的是平台维度",
);

const statsMain = statsContent.querySelector(".bot-main");
ok(statsMain.textContent.includes("42"), "概览渲染收到的消息数");
ok(statsMain.textContent.includes("平台 Top 10"), "平台占比卡片已渲染");
ok(statsMain.textContent.includes("qq"), "平台数据来自接口响应");

// 样式表: 清单条目没写 styles 时, 也要能靠模块自身的声明挂上
ok(
	documentStub.head.children.some(
		(l) => l.tagName === "LINK" && String(l.href).includes("/js/pages/stats/stats.css"),
	),
	"统计页的样式表已加载 (靠模块声明)",
);

statsContent.disposeBotContent();
globalThis.fetch = realFetch;

section("Bot 窗口：同 order 时核心可选页排在服务插件页之前");

// 与生产一致：acceptor 的 Bot 页 order 40，核心统计页也是 40。
// WebUI 一级导航里统计靠 before 锚点一定在上方；Bot 窗口没有锚点，只能靠来源优先级。
const acceptorView = {
	key: "chirucat-acceptor-acceptor",
	scope: "bot",
	service: "chirucat-acceptor",
	title: "受理人",
	icon: null,
	module: botModule,
	styles: [],
	order: 40,
	menu: [],
};

payload = pageViews(11, [filterView, botView, acceptorView], [coreBotStats]);
await serviceSync.sync();

// 信息页会去拉 bot/get，这里随便给个 404（不影响导航断言）
globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({ err: "nope" }) });

const orderContent = createBotContent({ id: "bot-a", name: "机器人A" });
documentStub.body.appendChild(orderContent);
await settle(12);

eq(
	orderContent.querySelector(".bot-nav").children.map((b) => b.getAttribute("aria-label")),
	["信息", "插件", "日志", "名单", "统计", "受理人", "设置"],
	"统计 (order 40, 核心) 排在受理人 (order 40, 服务) 之前",
);

orderContent.disposeBotContent();
globalThis.fetch = realFetch;

section("窄屏折叠菜单在列表变化时不崩");
setNarrow(true);
await app.navigate("home", { push: false });
const toggle = sideBar.querySelector(".sidebar-toggle");
ok(!!toggle, "折叠 header 条已渲染");
sideBar.querySelector(".spa-sidebar").scrollHeight = 300; // 内容自然高度
toggle.fire("click");
eq(toggle.getAttribute("aria-expanded"), "true", "窄屏点击展开");
ok(sideBar.querySelector(".spa-sidebar").style.height !== "0px", "展开时写出了具体高度");
app.sidebar.add(menuItem("丙", log));
eq(menuTitles(), ["概览", "明细", "丙"], "展开状态下增删菜单正常");
ok(sideBar.querySelector(".spa-sidebar").style.height === "300px", "列表变化后按新内容重算高度");
toggle.fire("click");
eq(toggle.getAttribute("aria-expanded"), "false", "再点收起");
eq(sideBar.querySelector(".spa-sidebar").style.height, "0px", "收起高度归零");
setNarrow(false);

section("核心可选页面: 随开关走同一份清单对账");

// 锚点页: 统计页应排在它之前 (与静态注册时的排版一致)
app.register({ id: "bots", title: "机器人", render: (el) => { el.textContent = "机器人页"; } });

const statsModule = dataModule(`
export default {
	render(container) {
		const bone = document.createElement("div");
		bone.className = "bone";
		bone.textContent = "统计页内容";
		container.appendChild(bone);
	},
};
`);
const statsView = {
	key: "stats",
	scope: "app",
	title: "统计",
	icon: "/img/icons/stats.svg",
	module: statsModule,
	before: "bots",
	order: 0,
	menu: [],
};

payload = pageViews(10, [filterView, botView], [statsView]);
await serviceSync.sync();
ok(app.hasPage("stats"), "统计模块开启时清单里带上统计页");
ok(
	app.listPages().findIndex((p) => p.id === "stats") + 1 === app.listPages().findIndex((p) => p.id === "bots"),
	"统计页插在机器人页之前",
);
ok(navHas("统计"), "活动栏出现统计按钮");
eq(serviceSync.coreAppliedIds(), ["stats"], "coreAppliedIds 与清单一致");

await app.navigate("stats", { push: false });
eq(pageBone(), "统计页内容", "统计页模块可正常打开");

// 服务页清单没动, 只有 corePagesVersion 变了: 依然要重新对账并摘掉统计页
payload = pageViews(10, [filterView, botView], []);
await serviceSync.sync();
await settle(6); // 注销当前页会异步落到兜底页面
eq(app.hasPage("stats"), false, "统计模块关闭后页面从活动栏消失");
eq(serviceSync.coreAppliedIds(), [], "本地记账同步清空");
ok(app.sidebar.currentPageId() !== "stats", "当时正打开它: 已落到别的页面");
const coreToasts = documentStub.body.querySelectorAll(".toast-msg");
ok(String(coreToasts[coreToasts.length - 1]?.textContent).includes("模块已停用"), "并且提示了原因");

payload = pageViews(10, [filterView, botView], [statsView]);
await serviceSync.sync();
ok(app.hasPage("stats"), "重新开启后统计页立即回来");
ok(navHas("统计"), "活动栏按钮也回来了");

const stableCoreOrder = app.listPages().map((p) => p.id).join(",");
payload = { ...pageViews(10, [filterView, botView], [statsView]), corePagesVersion: 2 };
await serviceSync.sync();
eq(app.listPages().map((p) => p.id).join(","), stableCoreOrder, "版本变化但清单没变: 重复对账幂等 (不重复注册、位置不漂移)");
eq(serviceSync.coreAppliedIds(), ["stats"], "核心页面记账不重复");

// 多个核心可选页面各有自己的 before 锚点: 互不干扰
const labModule = dataModule(`
export default {
	render(container) {
		const bone = document.createElement("div");
		bone.className = "bone";
		bone.textContent = "测试页内容";
		container.appendChild(bone);
	},
};
`);
const labView = {
	key: "test-lab",
	scope: "app",
	title: "测试页",
	icon: "/img/icons/test.svg",
	module: labModule,
	before: "logs",
	order: 0,
	menu: [],
};

payload = pageViews(10, [filterView, botView], [statsView, labView]);
await serviceSync.sync();
ok(app.hasPage("test-lab"), "清单里的第二个核心可选页面也被注册");
ok(
	app.listPages().findIndex((p) => p.id === "test-lab") + 1 === app.listPages().findIndex((p) => p.id === "logs"),
	"测试页按自己的 before 锚点插在日志页之前",
);
ok(
	app.listPages().findIndex((p) => p.id === "stats") + 1 === app.listPages().findIndex((p) => p.id === "bots"),
	"统计页仍按自己的锚点排在机器人页之前",
);
await app.navigate("test-lab", { push: false });
eq(pageBone(), "测试页内容", "测试页模块可正常打开");

const bothCoreOrder = app.listPages().map((p) => p.id).join(",");
payload = { ...pageViews(10, [filterView, botView], [statsView, labView]), corePagesVersion: 3 };
await serviceSync.sync();
eq(app.listPages().map((p) => p.id).join(","), bothCoreOrder, "多核心页面下重复对账也稳定");
eq(serviceSync.coreAppliedIds().sort(), ["stats", "test-lab"], "两个核心页面都只记一次");

section("页面加载失败: 旧页面与二级菜单一起卸载");

const doomedPage = makePage("doomed", "将失败", [menuItem("旧菜单", log)], log);
doomedPage.styles = ["/js/pages/doomed.css"];
app.register(doomedPage);
await app.navigate("doomed", { push: false });
await settle();
eq(pageBone(), "将失败-骨架", "先正常打开旧页面");
eq(menuTitles(), ["旧菜单"], "旧页面的二级菜单在位");
const doomedLink = documentStub.head.children.find(
	(l) => l.tagName === "LINK" && String(l.href).includes("doomed.css")
);
ok(!!doomedLink, "旧页面的样式表已加载");

app.register({ id: "broken", title: "坏页", load: async () => { throw new Error("加载失败(测试)"); } });
await app.navigate("broken", { push: false });
await settle();
ok(!!root.querySelector(".page-error"), "显示页面加载失败提示");
ok(log.includes("destroy:doomed"), "旧页面收到 destroy()");
ok(!documentStub.head.children.includes(doomedLink), "旧页面的样式表被移除");
ok(!sideBar.querySelector(".spa-sidebar"), "旧页面的二级菜单被卸载");
ok(documentStub.body.classList.contains("nav-collapsed"), "侧栏整块隐藏");
eq(titleEl.textContent, "坏页", "顶栏显示失败页面的标题");

// 菜单表没有被丢: 重新打开原页面时, 二级菜单照常挂上
await app.navigate("doomed", { push: false });
await settle();
eq(pageBone(), "将失败-骨架", "失败后还能重新打开原页面");
eq(menuTitles(), ["旧菜单"], "二级菜单随页面重新挂上");

section("长任务指示器 (callAPI 的 longTask 选项)");

const { callAPI } = await import("../src/webui/public/js/spa/api.js");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** 造一个可手动 settlement 的 fetch 响应 */
function deferred() {
	let resolve, reject;
	const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
	return {
		promise,
		ok: (data = {}) => resolve({ ok: true, status: 200, json: async () => data }),
		http: (status, data = {}) => resolve({ ok: status >= 200 && status < 300, status, json: async () => data }),
		fail: (err) => reject(err),
	};
}

/** 桩里没有 #id 选择器, 从 body 递归找出任务圆圈容器 */
function cornerDock() {
	const walk = (node) => {
		if (node.id === "task-dock") return node;
		for (const child of node.children) {
			const found = walk(child);
			if (found) return found;
		}
		return null;
	};
	return walk(documentStub.body);
}

/** 取角落容器里当前的圆环指示器 (只看还挂着的) */
function taskEls() {
	return cornerDock()?.querySelectorAll(".task") ?? [];
}

/** 把某个 fetch 桩固定到下一次调用上 */
function stubFetchOnce(d) {
	let seen = 0;
	globalThis.fetch = async () => {
		seen++;
		return d.promise;
	};
	return () => seen;
}

{
	// 1) 成功路径: 请求发出后立即有进行中的圆环, 完成后变打勾并保留片刻
	const d = deferred();
	stubFetchOnce(d);
	const p = callAPI("bot/state/update", { bot: "bot-a", state: true }, "POST", {
		key: "bot:bot-a:state",
		title: "正在启动 机器人A",
		dwell: 60,
	});
	await settle(2);

	const el = taskEls().find((t) => t.getAttribute("aria-label")?.includes("正在启动 机器人A"));
	ok(!!el, "longTask 请求发出后右下角出现指示器");
	ok(el.classList.contains("task-pending"), "进行中先给 pending 态");
	ok(String(el.textContent).includes("进行中"), "面板文案写明进行中");
	d.ok({ success: true });
	await p;
	ok(el.classList.contains("task-ok"), "请求成功后变为成功态");
	ok(String(el.textContent).includes("已完成"), "面板文案写明已完成");

	// 悬停暂停倒计时: 停留超过 dwell 仍不消失
	el.fire("mouseenter");
	await wait(140);
	ok(taskEls().includes(el), "指针悬停时倒计时暂停, 指示器不消失");
	ok(el.classList.contains("task-peek"), "悬停时展开面板");
	// 移开后按 dwell 重新计时, 再滑出移除 (slid + EXIT_MS)
	el.fire("mouseleave");
	await wait(60 + 200 + 60);
	ok(!taskEls().includes(el), "移开后重新计时并滑出移除");
}

{
	// 2) 失败路径: 面板写明错误原因
	const d = deferred();
	stubFetchOnce(d);
	const p = callAPI("bot/state/update", {}, "POST", {
		key: "bot:bot-a:state",
		title: "正在停止 机器人A",
		dwell: 40,
	});
	await settle(2);
	const el = taskEls().find((t) => t.getAttribute("aria-label")?.includes("正在停止 机器人A"));
	ok(!!el, "同 key 的新任务复用同一条指示器位置");
	d.http(500, { err: "配置锁住" }); // 业务错误走 !res.ok 分支
	let threw = false;
	try { await p; } catch { threw = true; }
	ok(threw, "接口报错仍向上抛给调用方");
	ok(el.classList.contains("task-fail"), "业务失败变为失败态");
	ok(String(el.textContent).includes("配置锁住"), "面板带出失败原因");
	await wait(40 + 200 + 60);
	ok(!taskEls().includes(el), "失败后停留结束同样移除");
}

{
	// 3) 同 key 并发: 只保留一条圆环, 全部结束才结算
	const first = deferred();
	const second = deferred();
	let n = 0;
	globalThis.fetch = async () => (n++ === 0 ? first.promise : second.promise);
	const p1 = callAPI("bot/state/update", {}, "POST", { key: "bot:dup:state", title: "正在启动 重复", dwell: 40 });
	const p2 = callAPI("bot/state/update", {}, "POST", { key: "bot:dup:state", title: "正在启动 重复", dwell: 40 });
	await settle(2);
	eq(taskEls().filter((t) => t.classList.contains("task-pending")).length, 1, "同 key 并发请求只留一条圆环");
	first.ok({});
	await p1;
	await settle(2);
	const el = taskEls().find((t) => t.classList.contains("task-pending"));
	ok(!!el, "同 key 还有一个请求未结束: 维持进行中");
	second.ok({});
	await p2;
	ok(el.classList.contains("task-ok"), "两个请求都结束才结算为成功");
	await wait(40 + 200 + 60);
}

{
	// 4) 未传 longTask 时不产生任何指示器
	const d = deferred();
	stubFetchOnce(d);
	const before = taskEls().length;
	const p = callAPI("bots/scan", {});
	await settle(2);
	eq(taskEls().length, before, "没传 longTask 的普通请求不出现指示器");
	d.ok({});
	await p;
}

globalThis.fetch = realFetch;

// ==================== 汇总 ====================

console.log(`\n${failures === 0 ? "全部通过" : "有失败"}: ${checks - failures}/${checks}`);
if (failures > 0) process.exitCode = 1;
