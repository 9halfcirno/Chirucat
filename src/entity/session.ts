export type SessionType = 
	| "private"
	| "group"
	| "channel"

export interface Session {
	/** 框架会话ID */
	id: string;
	/** 会话显示名称, 适配器尽量提供, 无法提供时为空字符串 */
	name?: string;
	/** 会话类型 */
	type: SessionType;
	/**
	 * 该会话所属的逻辑会话组 ID(union)。
	 * 
	 * 由于调用链路，适配器如果按文档正确调用 `ctx.session.resolve` 的话，在构造 Session 对象时，unionId 必然非 null
	 */
	unionId: string;
}