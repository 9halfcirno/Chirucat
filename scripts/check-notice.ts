/**
 * Notice 实体自检: 验证通知实体的构造、工厂路由与插件注册 API 的匹配语义。
 *
 * 覆盖:
 * - EntityFactory 对四类通知事件创建 Notice, 未建模事件仍返回 null
 * - Notice 挂载 session 视图(unionId 取自 core 设施)
 * - 构造守卫拒绝非通知类事件
 * - NoticeAPI(on/all) 的匹配器行为(类型层收窄在编译期, 这里钉住运行期)
 *
 * 用法:
 *   npx tsx scripts/check-notice.ts   (或 npm run check:notice)
 *
 * 不创建文件、不启动 Core; 退出码 0 表示全部通过。
 */
import { EntityFactory } from "../src/entity/factory";
import { Notice } from "../src/entity/notice";
import type { MemberAddEvent, MemberRemoveEvent } from "../src/protocols/event/member";
import type { SessionAddEvent } from "../src/protocols/event/session";
import type { MessageDeleteEvent } from "../src/protocols/event/message";
import type { BotEventMeta, BotEvents } from "../src/protocols/events";
import { NoticeAPI } from "../src/plugin/contexts/apis/notice";
import type { NoticeCallbackEntry } from "../src/plugin/contexts/types";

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

/** 最小 Bot 替身: Notice 构造时会读取 core.session.unionOf 与 core.user.getUnion */
const bot = {
	id: "probe-bot",
	core: {
		session: { unionOf: () => "union-session" },
		user: { getUnion: () => "union-user" },
	},
} as never;

const meta: BotEventMeta = { adapter: "qq-adapter", bot: "probe-bot" };

function memberRemove(): MemberRemoveEvent {
	return {
		type: "member.remove",
		memberId: "u:member-1",
		memberName: "小妖精",
		operatorId: "u:op-1",
		operatorName: "群主",
		sessionType: "group",
		sessionId: "s:group:G1",
		reason: "kick",
		time: 1784276757000,
		platform: "qq"
	};
}

/* ── 1. 工厂路由 ─────────────────────────────────────── */

console.log("工厂路由");

{
	const cases: Array<[BotEvents, boolean]> = [
		[{ ...memberRemove() }, true],
		[{
			type: "member.add",
			memberId: "u:m",
			sessionType: "group",
			sessionId: "s:group:G1",
			time: 0,
			platform: "qq"
		} as MemberAddEvent, true],
		[{
			type: "session.add",
			sessionType: "private",
			sessionId: "s:private:P1",
			time: 0,
			platform: "qq"
		} as SessionAddEvent, true],
		[{
			type: "message.delete",
			messageId: "M1",
			operatorId: "u:op",
			operatorName: "op",
			sessionType: "group",
			sessionId: "s:group:G1",
			time: 0,
			platform: "qq"
		} as MessageDeleteEvent, false]
	];

	for (const [event, isNotice] of cases) {
		const entity = EntityFactory.create(event, meta, bot);
		check(`${event.type} -> ${isNotice ? "Notice" : "null"}`,
			isNotice ? entity instanceof Notice : entity === undefined,
			String((entity as { type?: string })?.type ?? entity));
	}
}

/* ── 2. 实体形状 ─────────────────────────────────────── */

console.log("实体形状");

{
	const event = memberRemove();
	const notice = new Notice(event, meta, bot);

	check("event 原样挂载且类型收窄", notice.event.type === "member.remove" && notice.event.reason === "kick");
	check("session.id 取自事件", notice.session.id === "s:group:G1");
	check("session.type 取自事件", notice.session.type === "group");
	check("session.unionId 取自设施", notice.session.unionId === "union-session");
	check("time/platform 透传", notice.time === event.time && notice.platform === "qq");

	// 成员视图: 形状与 Message.sender 一致, unionId 反查由实体完成
	check("user 为被通知的成员", notice.user?.id === "u:member-1", JSON.stringify(notice.user));
	check("user.name 取自事件", notice.user?.name === "小妖精");
	check("user.unionId 取自设施", notice.user?.unionId === "union-user");
	check("operator 为操作者", notice.operator?.id === "u:op-1" && notice.operator?.name === "群主", JSON.stringify(notice.operator));

	// session 类通知: 没有"被通知的成员", user 必须为 null 而不是编造
	const sessionNotice = new Notice({
		type: "session.add",
		sessionType: "private",
		sessionId: "s:private:P1",
		time: 0,
		platform: "qq"
	} as SessionAddEvent, meta, bot);
	check("session 类通知 user 为 null", sessionNotice.user === null, JSON.stringify(sessionNotice.user));
	check("session 类通知无操作者时 operator 为 null", sessionNotice.operator === null);

	let threw = "";
	try {
		new Notice({ type: "message.delete" } as never, meta, bot);
	} catch (e) {
		threw = e instanceof Error ? e.message : String(e);
	}
	check("非通知类事件被构造守卫拒绝", threw.includes("Notice只接收通知类事件"), threw);
}

/* ── 3. 注册 API 匹配语义 ────────────────────────────── */

console.log("注册 API");

{
	const entries: NoticeCallbackEntry[] = [];
	const api = new NoticeAPI((entry) => entries.push(entry));

	api.on("member.remove", () => { });
	api.all(() => { });

	const removeNotice = new Notice(memberRemove(), meta, bot);
	const addNotice = new Notice({
		type: "member.add",
		memberId: "u:m",
		sessionType: "group",
		sessionId: "s:group:G1",
		time: 0,
		platform: "qq"
	}, meta, bot);

	check("on(type) 只匹配对应类型", entries[0].matcher(removeNotice) && !entries[0].matcher(addNotice));
	check("all 恒匹配", entries[1].matcher(removeNotice) && entries[1].matcher(addNotice));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed > 0 ? 1 : 0;
