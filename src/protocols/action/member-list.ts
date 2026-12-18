/**
 * 会话成员的轻量数据, 不是 User 实体
 */
export interface Member {
	/** 成员的框架用户 id */
	id: string;

	/** 会话内展示名, 群名片/服务器昵称优先; 平台不提供时缺省 */
	name?: string;
}

/**
 * 获取会话成员列表
 * @optional 并非所有平台均会提供该API, 未实现的适配器返回 ACTION_UNSUPPORTED; 私聊会话没有成员列表概念, 返回 PARAMS_INVALID
 * @alpha 该动作处于试验阶段
 */
export interface MemberList {
	type: "member.list";

	/** 目标会话, 仅群/服务器类会话有意义 */
	session: string;

	/** 分页游标: 上一次响应的 nextCursor 原样传回, 首次调用不传; 对调用方不透明 */
	cursor?: string;

	/** 单页数量提示; 平台可能钳制(如Discord的1000)或无视(OB11一次全量), 翻页是否继续只看 nextCursor */
	limit?: number;
}

export type MemberListResponse = {
	/** 成员列表 */
	members: Member[];

	/** 还有下一页时的取页凭证; 缺省表示没有更多 */
	nextCursor?: string;
};
