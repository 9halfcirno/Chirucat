import type { Bot } from "../bot/bot";
import type { BotEventMeta, BotEvents } from "../protocols/events";
import type { SessionManager } from "../internal/session-manager";
import type { UserManager } from "../internal/user-manager";
import { Interaction } from "./interaction";
import { Message } from "./message";
import { Notice } from "./notice";

const EntityFactory = {
	create(event: BotEvents, meta: BotEventMeta, bot: Bot) {
		if (event.type === "message.create") {
			return new Message(event, meta, bot);
		}
		if (event.type === "interaction.create") {
			return new Interaction(event, meta, bot);
		}
		if (
			event.type === "member.add" ||
			event.type === "member.remove" ||
			event.type === "session.add" ||
			event.type === "session.remove"
		) {
			return new Notice(event, meta, bot);
		}
	}
}

export { EntityFactory }