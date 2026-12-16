import fs from "fs/promises";
import path from "path";

import type { Core } from "../../../core";
import type { Bot } from "../../../bot/bot";
import type { ConfigValues } from "../../../config/types";
import type { ConfigManager } from "../../../config/manager";
import type { ConfigRoot } from "../../../config/types";
import type { UserManager } from "../../../internal/user-manager";
import { SettingsApplyError } from "../../../config/settings/manager";
import { SettingsError } from "../../../config/settings/types";

/**
 * api 模块的公共工具
 *
 * 各端点原本各自重复写着同一批样板: core 守卫、Bot 查找、`{ err, code }`
 * 字面量、平台账号参数校验……写法与字段顺序渐渐漂移(有的漏带 code, 有的
 * 抛 409 却表示"不存在")。这里集中维护一份, 端点只描述"要什么"。
 */

/**
 * handler 抛出的 API 错误对象
 *
 * 与 `server.ts` 的 `APIError` 同构 —— 服务器侧靠 `isAPIError` 识别它, 把
 * `code` 当 HTTP 状态码回给前端。api 模块共用这一份, 不再各写字面量。
 */
export interface APIError {
	err: string;
	code: number;
	details?: unknown;
}

/**
 * 抛出一条 API 错误, 中止当前 handler
 *
 * `code` 作为 HTTP 状态码返回给前端; 服务器侧会把超出 400-599 的值兜成 500,
 * 但调用方应当自己给对(404 表示不存在、409 表示冲突、503 表示暂时不可用)。
 */
export function fail(code: number, err: string, details?: unknown): never {
	const error: APIError = { code, err };
	if (details !== undefined) error.details = details;
	throw error;
}

/** Core 未连接时抛 503 —— 独立启动的 WebUI 没有核心, 依赖核心的端点都先过这一关 */
export function requireCore(core: Core | undefined): Core {
	if (core) return core;
	fail(503, "WebUI未连接到核心");
}

/** 用户模块未就绪时抛 503 —— 它在 Core.init 早期就建立, 只有核心正在关闭时才可能为空 */
export function requireUser(core: Core): UserManager {
	if (core.user) return core.user;
	fail(503, "核心用户模块未就绪");
}

/** 取目标 Bot, 不存在抛 404 */
export function requireBot(core: Core, id: string): Bot {
	const bot = core.bot.bots.get(id);
	if (bot) return bot;
	fail(404, id ? `目标Bot不存在: ${id}` : "目标Bot不存在");
}

/** 取目标 Bot 并要求它正在运行, 未启动抛 503(插件启停等操作依赖运行态) */
export function requireRunningBot(core: Core, id: string): Bot {
	const bot = requireBot(core, id);
	if (bot.running) return bot;
	fail(503, id ? `目标Bot未启动: ${id}` : "目标Bot未启动");
}

/**
 * 校验并取出一个 `{ platform, id }` 目标, 两者都必须是非空字符串
 *
 * `field` 给嵌套场景(如 `user/account/bind` 的 source/target)用, 错误信息会带上字段名。
 */
export function parseTarget(value: unknown, field?: string): { platform: string; id: string } {
	const { platform, id } = (value ?? {}) as { platform?: unknown; id?: unknown };
	const prefix = field ? `${field}.` : "";
	if (typeof platform !== "string" || !platform.trim()) {
		fail(400, `${prefix}platform 必须是非空字符串`);
	}
	if (typeof id !== "string" || !id.trim()) {
		fail(400, `${prefix}id 必须是非空字符串`);
	}
	return { platform: platform.trim(), id: id.trim() };
}

/** 可编辑配置的实体形状: `Plugin` 与 `Service` 都满足 */
export type ConfigTarget = {
	id: string;
	config: ConfigManager | null;
	configSchema: ConfigRoot | null;
};

/**
 * 取一份可编辑的插件/服务配置
 *
 * 两个配置端点的共同前置: 实体停用时会清空 config, 读取类接口需要按需重新
 * 装配一次(`setup`), 装配不上就 404; 更新类接口不传 `setup`, 直接拒绝。
 * 返回 `define`(控件定义)与 `config`(值管理器), 由端点自己决定返回体形状 ——
 * 插件/服务两端刻意不对称的字段不在这里合并。
 *
 * @param entity 目标插件或服务插件
 * @param label 错误文案里的主体名, 形如 "插件" / "服务插件"
 * @param setup 可选的重装配回调, 由对应宿主提供
 */
export async function requirePluginConfig<T extends ConfigTarget>(
	entity: T,
	label: string,
	setup?: (entity: T) => Promise<void>,
): Promise<{ config: ConfigManager; define: ConfigRoot | null }> {
	if (!entity.config && setup) await setup(entity);
	const config = entity.config;
	if (!config) fail(404, `${label} ${entity.id} 没有可用的配置`);
	return { config, define: entity.configSchema };
}

/**
 * 校验并保存一份插件/服务插件配置
 *
 * 两种 `ConfigManager` 结构完全一致, 只是取实例的途径不同(Bot 插件先扫描、
 * 服务插件按需装配), 校验与落盘的流程共用这里。校验不通过不落盘, `details`
 * 带字段级错误供前端定位到具体控件。
 *
 * @param config 目标的配置管理器
 * @param patch 提交值(前端 config-editor 的 getValues() 输出)
 * @param label 错误信息里的名称, 形如 "插件 xxx" / "服务插件 xxx"
 */
export async function savePluginConfig(
	config: ConfigManager,
	patch: unknown,
	label: string,
): Promise<{ success: true; config: ConfigValues }> {
	const errors = config.validate(patch);
	if (errors.length) {
		const detail = errors
			.map(e => `${e.path || "配置"}: ${e.message}`)
			.join("; ");
		fail(400, `${label} 的配置校验未通过: ${detail}`, errors);
	}

	try {
		await config.update(patch);
	} catch (e) {
		fail(500, `保存 ${label} 的配置失败: ${(e as Error).message}`);
	}

	// 回传规范化后的值: 隐藏项、缺失键已被补齐, 便于前端与后端对齐
	return { success: true, config: config.values() };
}

export const FAVICON_TYPES = [
	".png",
	".jpg",
	".gif",
	".webp",
	".svg",
	".ico",
	".bmp",
	".jpeg",
] as const

export type FaviconExt = (typeof FAVICON_TYPES)[number]

export const FAVICON_MIME_MAP: Record<FaviconExt, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".bmp": "image/bmp",
}

export interface FaviconResult {
	/** 完整路径（returnFullPath 为 true 时）或文件名 */
	path: string
	/** 原始文件名 */
	fileName: string
	/** 小写扩展名，如 ".png" */
	ext: FaviconExt
	/** 对应的 MIME 类型，如 "image/png" */
	mimeType: string
}

export interface FindFaviconOptions {
	/** 允许的扩展名列表，默认 FAVICON_TYPES */
	types?: readonly string[]
	/** 是否返回完整路径，默认 true */
	returnFullPath?: boolean
}

function isFaviconExt(ext: string, allowed: readonly string[]): ext is FaviconExt {
	return allowed.includes(ext) && ext in FAVICON_MIME_MAP
}

/**
 * 读取指定目录下的 favicon 或 icon 文件，优先匹配 `icon` + `.png` 组合
 */
export async function findFavicon(
	dirPath: string,
	options: FindFaviconOptions = {},
): Promise<FaviconResult | null> {
	const types = (options.types ?? FAVICON_TYPES).map((t) => t.toLowerCase())
	const returnFullPath = options.returnFullPath ?? true

	let entries
	try {
		entries = await fs.readdir(dirPath, { withFileTypes: true })
	} catch (err: unknown) {
		const code = (err as NodeJS.ErrnoException)?.code
		if (code === "ENOENT" || code === "ENOTDIR") return null
		throw err
	}

	const candidates = entries
		.filter((entry) => entry.isFile())
		.map((entry) => {
			const ext = path.extname(entry.name).toLowerCase()
			const baseName = path.basename(entry.name, path.extname(entry.name)).toLowerCase()
			return {
				fileName: entry.name,
				baseName,
				ext,
			}
		})
		.filter((item): item is { fileName: string; baseName: string; ext: FaviconExt } =>
			isFaviconExt(item.ext, types),
		)

	if (candidates.length === 0) return null

	/**
	 * 优先级打分（数字越小优先级越高）：
	 * 0: 含 "icon" + ".png"
	 * 1: 含 "icon" + 其他支持后缀
	 * 2: 含 "favicon" + ".png"
	 * 3: 含 "favicon" + 其他支持后缀
	 * 4: 其他支持后缀的图片
	 */
	function getScore(item: { baseName: string; ext: FaviconExt }): number {
		const hasIcon = item.baseName.includes("icon")
		const hasFavicon = item.baseName.includes("favicon")
		const isPng = item.ext === ".png"

		if (hasIcon && isPng) return 0
		if (hasIcon) return 1
		if (hasFavicon && isPng) return 2
		if (hasFavicon) return 3
		return 4
	}

	candidates.sort((a, b) => {
		const scoreDiff = getScore(a) - getScore(b)
		if (scoreDiff !== 0) return scoreDiff

		const aExact = a.baseName === "icon" || a.baseName === "favicon" ? 0 : 1
		const bExact = b.baseName === "icon" || b.baseName === "favicon" ? 0 : 1
		if (aExact !== bExact) return aExact - bExact

		const extDiff = types.indexOf(a.ext) - types.indexOf(b.ext)
		if (extDiff !== 0) return extDiff

		return a.fileName.localeCompare(b.fileName)
	})

	const best = candidates[0]!;
	return {
		path: returnFullPath ? path.join(dirPath, best.fileName) : best.fileName,
		fileName: best.fileName,
		ext: best.ext,
		mimeType: FAVICON_MIME_MAP[best.ext],
	}
}

function hashString(str: string): number {
	let h = 2166136261;
	for (let i = 0; i < str.length; i++) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

/**
 * 根据插件唯一标识生成对称像素 SVG 的 data URI，可直接赋值给 <img src="...">
 */
export function createPluginIdenticonDataUri(seed: string, foregroundColor?: string): string {
	const hash = hashString(seed);
	const hue = hash % 360;
	// 如果外面不传固定颜色，就按哈希自动生成一个适合暗色面板的高辨识度色调
	const fill = foregroundColor ?? `hsl(${hue}, 68%, 62%)`;

	// 5x5 左右对称网格，只需决定前 3 列（15 bit）
	let activeCount = 0;
	const rects: string[] = [];

	for (let row = 0; row < 5; row++) {
		const cols: boolean[] = [];
		for (let col = 0; col < 3; col++) {
			const bit = ((hash >>> (row * 3 + col)) & 1) === 1;
			cols.push(bit);
		}
		cols.push(cols[1]!, cols[0]!);

		for (let col = 0; col < 5; col++) {
			if (cols[col]) {
				activeCount++;
				// 留出 1 单位内边距，让图案在圆形容器里不会贴边被裁掉
				rects.push(`<rect x="${col + 1}" y="${row + 1}" width="1" height="1" />`);
			}
		}
	}

	// 兜底：防止极少数情况格子太少显得空荡荡
	if (activeCount < 4) {
		rects.push(`<rect x="3" y="3" width="1" height="1" rx="0.18"/>`);
	}

	// viewBox="0 0 7 7" 给四周留了 1 单位安全边距，放进圆形图标里超协调
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7" fill="${fill}">${rects.join("")}</svg>`;

	return svg;
}

/**
 * 把设置域的 patch 错误翻译成 API 错误
 *
 * - `SettingsError`: 校验没过, 值没落盘 → 400, details 带字段级错误
 * - `SettingsApplyError`: 值已落盘但热应用失败 → 500, 报"存住了但没生效",
 *   而不是笼统的保存失败(前端据此提示用户重启)
 * - 其余未知错误: 一并 500
 *
 * bot/config/update / settings/update 共用这一段。
 *
 * @param e patch 抛出的错误
 * @param label 错误信息里的动作名, 形如 "保存设置" / "保存Bot设置"
 */
export function rethrowSettingsError(e: unknown, label: string): never {
	if (e instanceof SettingsError) {
		fail(400, e.message, e.details);
	}
	if (e instanceof SettingsApplyError) {
		fail(
			500,
			e.message,
			{ values: e.outcome.values, changed: e.outcome.changed },
		);
	}
	fail(500, `${label}失败: ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * 取整数并夹在 [min, max] 内; 非数字时用默认值
 *
 * 分页参数等"客户端给的数字不可信"场景共用(users/list / users/overview)。
 */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(Math.max(Math.trunc(value), min), max);
}
