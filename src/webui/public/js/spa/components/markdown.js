/**
 * Markdown 渲染组件
 *
 * 依赖两个 CDN 全局变量 (见 index.html):
 *   window.markdownit  markdown-it 渲染器 (必需)
 *   window.hljs        highlight.js, 代码块着色 (可选)
 *
 * 只对外提供两件事:
 *   renderMarkdown(text) → HTML 字符串
 *   createMarkdownBody(text) → 带 .markdown-body 的容器元素
 *
 * 为什么不用 hljs.highlightElement 逐块处理:
 *   markdown-it 的 highlight 回调在生成 HTML 时就能直接拿到围栏代码的原文,
 *   一次成型; highlightElement 要先插进 DOM 再回头遍历, 且重复调用会把已经
 *   高亮过的内容再处理一遍。
 *
 * 两级降级:
 *   没有 markdownit → 输出转义后的纯文本, 页面仍可读
 *   没有 hljs / 语言未注册 → 输出未着色的 <pre><code class="language-xxx">,
 *   结构与样式不变, 只是没有颜色
 */

/** 渲染结果的容器类名, 对应 css/components/markdown.css */
const BODY_CLASS = "markdown-body"

/** 复用同一个渲染器: markdown-it 实例构造时要做插件注册, 没必要每次重建 */
let mdInstance = null

const ESCAPE_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }

/** 与 markdown-it 的 utils.escapeHtml 等价, 不依赖实例就能用 */
function escapeHtml(value) {
	return String(value).replace(/[&<>"]/g, (ch) => ESCAPE_MAP[ch])
}

/**
 * 取 fence 的语言名。
 *
 * markdown-it 传进来的已经是 info 的第一个词, 这里仍做一次净化:
 * 语言名要拼进 class 属性, 只允许字母数字与 # + . - _。
 */
function sanitizeLang(lang) {
	return String(lang ?? "").trim().replace(/[^\w#+.-]/g, "")
}

/**
 * 围栏代码块渲染 (markdown-it 的 highlight 回调)
 *
 * 返回值以 <pre 开头时, markdown-it 会原样使用; 否则它会把返回值包进
 * 自己的 <pre><code>。所以这里连外层一起生成, 才能把 hljs 类挂上去。
 */
function highlightFence(code, lang) {
	const name = sanitizeLang(lang)
	const hljs = globalThis.hljs

	if (name && typeof hljs?.getLanguage === "function" && hljs.getLanguage(name)) {
		try {
			const { value } = hljs.highlight(code, { language: name, ignoreIllegals: true })
			return `<pre class="hljs"><code class="language-${name}">${value}</code></pre>`
		} catch {
			/* language 存在但高亮失败: 落到下面的未着色分支 */
		}
	}

	const langAttr = name ? ` class="language-${name}"` : ""
	return `<pre><code${langAttr}>${escapeHtml(code)}</code></pre>`
}

/** 惰性构造渲染器; markdown-it 尚未加载时返回 null */
function getMarkdownIt() {
	if (mdInstance) return mdInstance

	const factory = globalThis.markdownit
	if (typeof factory !== "function") return null

	mdInstance = factory({
		/* README 来自插件作者, 默认关掉内联 HTML: 不让原始标签直接进 innerHTML。
		 * 需要展示 HTML 时应在后端做白名单净化, 而不是在这里放开。 */
		html: false,
		linkify: false,
		breaks: false,
		highlight: highlightFence,
	})
	return mdInstance
}

/**
 * 渲染 markdown 为 HTML 字符串
 * @param {string} text markdown 原文
 * @returns {string} HTML
 */
export function renderMarkdown(text) {
	const source = text == null ? "" : String(text)
	const md = getMarkdownIt()
	if (!md) return `<p>${escapeHtml(source)}</p>`
	return md.render(source)
}

/**
 * 创建承载渲染结果的容器
 * @param {string} text markdown 原文
 * @returns {HTMLDivElement} 带 .markdown-body 类的元素
 */
export function createMarkdownBody(text) {
	const el = document.createElement("div")
	el.className = BODY_CLASS
	el.innerHTML = renderMarkdown(text)
	return el
}
