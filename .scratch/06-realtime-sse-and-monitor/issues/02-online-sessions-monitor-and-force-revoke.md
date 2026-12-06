# 02: 在线用户（活跃 Session）分页监控、防提权强退与 SSE 实时下线联动

**What to build:** 交付端到端的「在线用户」监控与会话治理能力：受权管理员可在后端分页查询当前所有活跃未过期 **Session**（按 **Data Scope** 隔离并附带 **User**、**Department** 与 **Impersonation** 归属信息），支持一键强退单个 **Session** 或某 **User** 的全部 **Session**；强退动作遵循防提权不变量、立即吊销 Better Auth 会话、写入 **Audit Log** 并经 Redis Pub/Sub 即时推送 `session.revoked` SSE 事件，在 `apps/admin` 的 `/monitor/online` 页面完整呈现与操作。

**Blocked by:** 01: 监控权限目录、多副本 SSE 实时推送总线与前端全局联动（强退弹窗 + 公告红点）

**Status:** resolved

- [x] 在 `apps/api` 新增 `monitor/online` OpenAPI 模块，提供 `GET /api/monitor/online`（`monitor:online:list`）：聚合查询当前活跃未过期 **Session**（`expiresAt > now()`）及其关联 **User**、**Department** 与可选 **Impersonation** 操作人信息，严格受调用方五级 **Data Scope** 过滤，支持按关键字（用户名/姓名/IP）、部门子树 `deptId` 与仅看模拟登录 `impersonatedOnly` 筛选排序，标记当前会话与 **Super Admin** 标识，且绝不向客户端暴露原始 `session.token`
- [x] 提供单会话强退 `DELETE /api/monitor/online/sessions/{sessionId}` 与按用户批量强退 `DELETE /api/monitor/online/users/{userId}/sessions`（均声明 `monitor:online:revoke`、`rateTier: "sensitive"` 及 **Audit Log** 审计）：通过受控 `sessionGovernance` 吊销目标 Better Auth **Session**（含操作人发起的活跃 **Impersonation** 会话），强制校验 **Data Scope** 与防提权不变量（禁止非 **Super Admin** 强退 **Super Admin** 会话，禁止越权强退数据范围外用户），并在吊销后立即发布 `session.revoked` SSE 事件通知被踢端
- [x] 同步 OpenAPI 契约与前端类型客户端（`pnpm openapi:sync`），在 `apps/admin` 侧边栏「系统监控」分组注册「在线用户」入口与路由 `/monitor/online`（受 `monitor:online:list` 路由守卫与菜单过滤保护）
- [x] 构建 `/monitor/online` 页面：基于 `defineTableSearch` 持久化 URL 筛选与排序状态，展示活跃 **Session** 列表（用户、部门、模拟登录徽章、来源 IP、客户端 UA、登录/过期时间与当前会话标记），通过 `useApiAction` + `ConfirmDialog` 提供受 `monitor:online:revoke` 权限控制的「强退会话」与「踢下线该用户全部会话」操作（对受保护的 **Super Admin** 会话清晰置灰/提示）
- [x] 编写后端集成测试（Testcontainers PG 17 + Redis 7）：覆盖分页/关键字/部门子树筛选、五级 **Data Scope** 隔离、非 **Super Admin** 强退 **Super Admin** 返回 `403`、强退后目标 **Session** 下次请求立即 `401`、生成对应 **Audit Log** 记录以及被踢连接实时收到 `session.revoked` SSE 帧

**Resolution note:** 已落地 `apps/api/src/modules/monitor/online/{schema,service,route}.ts`、OpenAPI 类型同步、`apps/admin` `/monitor/online` 页面与菜单注册，以及 `monitor-online.integration.test.ts`；format/lint/typecheck 与 PG 17 + Redis 7 集成测试全绿。
