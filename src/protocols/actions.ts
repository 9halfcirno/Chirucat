import type { InteractionRespond, InteractionRespondResponse } from "./action/interaction-respond";
import type { MemberList, MemberListResponse } from "./action/member-list";
import type { MessageDelete, MessageDeleteResponse } from "./action/message-delete";
import type { MessageSend, MessageSendResponse } from "./action/message-send";
import type { MessageUpdate, MessageUpdateResponse } from "./action/message-update";
import type { ActionErrorCode } from "./errors";

export type BotActions =
	| MessageSend
	| MessageDelete
	| MessageUpdate
	| InteractionRespond
	| MemberList

export type ActionResponseMap = {
	"message.send": MessageSendResponse;
	"message.delete": MessageDeleteResponse;
	"message.update": MessageUpdateResponse;
	"interaction.respond": InteractionRespondResponse;
	"member.list": MemberListResponse;
};

export interface ActionFailureResponse {
	success: false;
	error: string; // 失败时的错误描述消息
	code: ActionErrorCode; // 错误码
}

export type ActionSuccessResponse<K extends BotActions["type"]> = {
	success: true;
} & ActionResponseMap[K];

export type ActionResponses = {
	[K in BotActions["type"]]: ActionSuccessResponse<K> | ActionFailureResponse;
};