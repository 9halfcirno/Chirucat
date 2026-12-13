import type { MessageBlockReceive, MessageBlockSend } from "../../src/protocols/message-block";
import type { DiscordAttachment, DiscordMessage, DiscordUser } from "./types";

/**
 * 消息编解码(纯函数)
 *
 * 收(平台 -> 协议): {@link parseDiscordMessage} 把 content + attachments 解析成消息块。
 * 发(协议 -> 平台): {@link renderBlocks} 把消息块渲染成 content 与待上传文件列表。
 *
 * Discord 的消息不是段数组, 而是一段 markdown 文本内嵌 `<@id>` 等"标记语法",
 * 因此收侧用正则切分 content, 发侧把 mention 块重新拼回标记语法。
 *
 * 本模块是纯函数(平台标识转换通过 {@link DiscordCodecDeps} 注入), 可被自检脚本直接调用。
 */

/** 解析结果 */
export type ParsedDiscordMessage = {
	/** 解析出的消息块 */
	blocks: MessageBlockReceive[];
};

/** 编解码所需的框架能力 */
export interface DiscordCodecDeps {
	/** 平台用户 id -> 框架账号 uuid (收) */
	resolveUserId: (platformId: string) => string;
	/** 框架账号 uuid -> 平台用户 id (发); 解析不到返回 null */
	resolvePlatformId: (userId: string) => string | null;
}

/** 发送侧的提及块(允许携带 name 作展示兜底, 同 OneBot11 适配器约定) */
export type SendMentionBlock = Extract<MessageBlockSend, { type: "mention" }>;

export type SendableBlock =
	| Extract<MessageBlockSend, { type: "text" | "image" | "video" | "audio" }>
	| (SendMentionBlock & { name?: string });

/** 发送侧的一个待上传文件 */
export interface SendFile {
	filename: string;
	data: Buffer;
}

// -------------------- 收: 平台 -> 协议 --------------------

/**
 * `<@user>` / `<@!user>` 的用户提及标记
 * `<@&role>` 角色提及与 `<#channel>` 频道提及按原文本保留
 */
const USER_MENTION_PATTERN = /<@!?(\d+)>/g;

/** 解析一条 Discord 消息(content 内嵌标记 + attachments) */
export function parseDiscordMessage(message: DiscordMessage, deps: DiscordCodecDeps): ParsedDiscordMessage {
	const blocks: MessageBlockReceive[] = [];

	// 正文: 按 `<@id>` 切开, 文本与提及交错
	const content = typeof message.content === "string" ? message.content : "";
	const pattern = new RegExp(USER_MENTION_PATTERN.source, "g");

	let cursor = 0;
	let match: RegExpExecArray | null;

	while ((match = pattern.exec(content)) !== null) {
		if (match.index > cursor) pushText(blocks, content.slice(cursor, match.index));
		const platformId = match[1] ?? "";
		if (platformId) {
			const id = deps.resolveUserId(platformId);
			const user = findMentionUser(message.mentions, platformId);
			// 带上昵称让下游渲染成 @昵称 而不是 @uuid
			const name = displayName(user) ?? undefined;
			blocks.push(name ? { type: "mention", id, name } : { type: "mention", id });
		}
		cursor = match.index + match[0].length;
	}
	if (cursor < content.length) pushText(blocks, content.slice(cursor));

	// 附件: 按类型分派; 无法识别类型的媒体按文件名扩展名兜底
	for (const attachment of message.attachments ?? []) {
		const block = attachmentToBlock(attachment);
		if (block) blocks.push(block);
	}

	return { blocks };
}

/** 剥离开头指向本 Bot 的提及(与 OneBot11 适配器同构: 指令系统按 text 前缀匹配) */
export function stripLeadingSelfMention(
	blocks: MessageBlockReceive[],
	selfId: string | null
): MessageBlockReceive[] {
	if (!selfId || blocks.length === 0) return blocks;

	let index = 0;
	while (index < blocks.length) {
		const block = blocks[index];
		if (!block || block.type !== "text" || block.text.trim() !== "") break;
		index++;
	}

	const lead = blocks[index];
	if (!lead || lead.type !== "mention" || lead.id !== selfId) return blocks;

	const rest = blocks.slice(index + 1);

	const first = rest[0];
	if (first && first.type === "text") {
		const text = first.text.trimStart();
		if (text) rest[0] = { type: "text", text };
		else rest.shift();
	}

	return rest;
}

/** 附件 -> 消息块; 图片/音频/视频按 content_type 或扩展名判断, 其余退化为文本占位 */
function attachmentToBlock(attachment: DiscordAttachment): MessageBlockReceive | null {
	if (!attachment.url) return null;

	const contentType = attachment.content_type ?? guessContentType(attachment.filename);

	if (contentType.startsWith("image/")) return { type: "image", url: attachment.url };
	if (contentType.startsWith("audio/")) return { type: "audio", url: attachment.url };
	if (contentType.startsWith("video/")) return { type: "video", url: attachment.url };

	// 未建模的类型(文件/字体等): 占位文本, 原始数据仍在 event.source 里
	return { type: "text", text: `[文件: ${attachment.filename}]` };
}

/** 按扩展名猜 content_type(附件缺 content_type 时的兜底) */
function guessContentType(filename: string): string {
	const ext = filename.split(".").pop()?.toLowerCase() ?? "";
	if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image/" + ext;
	if (["mp3", "ogg", "wav", "flac", "m4a"].includes(ext)) return "audio/mpeg";
	if (["mp4", "webm", "mov", "mkv"].includes(ext)) return "video/mp4";
	return "application/octet-stream";
}

function findMentionUser(mentions: DiscordUser[] | undefined, platformId: string): DiscordUser | null {
	return mentions?.find((user) => user?.id === platformId) ?? null;
}

/** 用户展示名: global_name > username > id */
export function displayName(user: DiscordUser | null | undefined): string | null {
	if (!user) return null;
	if (user.global_name) return user.global_name;
	if (user.username) return user.username;
	return user.id ?? null;
}

function pushText(blocks: MessageBlockReceive[], raw: string): void {
	if (raw) blocks.push({ type: "text", text: raw });
}

// -------------------- 发: 协议 -> 平台 --------------------

/** 渲染结果: content 为标记文本, files 为需要 multipart 上传的媒体 */
export type RenderedMessage = {
	content: string;
	/** 未能落成文件的媒体块, 其 URL 会由调用方写进正文降级 */
	pendingUrls: string[];
	files: SendFile[];
};

/**
 * 消息块 -> Discord 发送载荷
 *
 * - text 拼进 content; mention 重新渲染成 `<@id>` 标记;
 * - 媒体块带 buffer 时直接落成文件; 带 url 时登记到 pendingUrls,
 *   由动作层下载后上传, 下载失败的再退化为正文 URL(Discord 会渲染成预览卡片)。
 */
export function renderBlocks(blocks: SendableBlock[], deps: DiscordCodecDeps, extensionOf: (type: string) => string): RenderedMessage {
	const parts: string[] = [];
	const files: SendFile[] = [];
	const pendingUrls: string[] = [];

	for (const block of blocks) {
		switch (block.type) {
			case "text":
				if (block.text) parts.push(String(block.text));
				break;

			case "mention": {
				const platformId = deps.resolvePlatformId(block.id);
				if (platformId) parts.push(`<@${platformId}>`);
				else if (block.name) parts.push(`@${block.name}`);
				break;
			}

			case "image":
			case "audio":
			case "video": {
				const file = toSendFile(block, extensionOf(block.type));
				if (file) {
					files.push(file);
				} else if (typeof block.url === "string" && block.url) {
					pendingUrls.push(block.url);
				}
				break;
			}
		}
	}

	return { content: parts.join(""), pendingUrls, files };
}

/** 媒体块 -> 待上传文件; buffer 优先, 无 buffer 时返回 null 交给 URL 降级路径 */
function toSendFile(block: Extract<SendableBlock, { type: "image" | "video" | "audio" }>, extension: string): SendFile | null {
	const buffer = block.buffer;
	if (!buffer) return null;
	const view = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
	return { filename: `media.${extension}`, data: view };
}

// -------------------- 其他 --------------------

/** 把消息块拼成一段可读文本(用于事件 `text` 字段与日志) */
export function blocksToText(blocks: MessageBlockReceive[]): string {
	let out = "";

	for (const block of blocks) {
		switch (block.type) {
			case "text":
				out += block.text;
				break;
			case "image":
				out += "[图片]";
				break;
			case "audio":
				out += "[音频]";
				break;
			case "video":
				out += "[视频]";
				break;
			case "mention":
				out += `@${block.name ?? block.id}`;
				break;
			default:
				break;
		}
	}

	return out;
}
