# MemberList

## 概述

该Action表示获取指定会话的成员列表, 对应Action类型`member.list`。属于**可选实现**的Action: 并非所有平台都会提供成员列表API, 未实现的适配器返回`ACTION_UNSUPPORTED`。

## 结构

```ts
interface MemberList {
	type: "member.list";
	// 目标会话框架id(会话uuid)
	session: string;
	// 分页游标(可选): 上一次响应的nextCursor原样传回, 首次调用不传
	cursor?: string;
	// 单页数量提示(可选)
	limit?: number;
}
```

### 字段

- `type`: 固定为`member.list`
- `session`: 目标会话的框架id(会话uuid)。仅群/服务器类会话有意义 —— 私聊没有成员列表概念, 适配器返回`PARAMS_INVALID`
- `cursor`: 分页游标, 对调用方不透明; 平台由适配器自行映射(如Discord的`after`参数)
- `limit`: 单页数量提示。平台可能钳制到自身上限(Discord为1000), 也可能直接无视(OneBot11无服务端分页, 一次返回全部成员)

## 响应

该Action响应成功时返回如下

```ts
{
	success: true;      // 响应成功标志
	members: Member[];  // 成员列表
	nextCursor?: string; // 还有下一页时的取页凭证; 缺省表示没有更多
}
```

其中`Member`是轻量结构, 刻意不是`User`实体:

```ts
interface Member {
	id: string;   // 成员的框架用户id
	name?: string; // 会话内展示名(群名片/服务器昵称优先); 平台不提供时缺省
}
```

### 设计说明

- **不含`permission`**: 权限等级由权限服务在消息路径上写入`msg.sender.permission`, 框架对成员列表填不出真值; 需要判定成员权限时走权限服务的查询能力
- **不含`unionId`**: 调用方需要跨平台身份时用`ctx.user.getUnion`自行查询, 避免大列表的隐式批量查询成本

### 翻页

翻页契约只有一条: `nextCursor`存在就带着它继续取, 缺省即终点。不分页的平台(OneBot11)永远单页; 分页平台在"剩余恰好整页"时会多一次空页调用才终止, 属于正常现象。

注意: 翻页期间成员可能进出会话, 本Action不保证快照一致性, 适合花名册/统计等场景, 不要用于事务性同步。
