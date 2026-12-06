# `apps/api` 后端编码与模块边界规范

## 模块表与 Schema 归属（单点真相）

- **`modules/sessions`**：独占 `schema.session`（尤其是 `session.token`）、Better Auth 服务端管理调用及 `currentSessionResponseSchema`（`src/modules/sessions/schema.ts`）。其他模块通过 `sessionGovernance` 方法操作会话（如 `findActiveSessionSummaryById`、`listActiveSessionSummariesByUser`、`isSessionImpersonatedBy`、`revokeActiveSessionById`、`revokeUserSessions`），禁止在其他模块直接查询 `schema.session.token` 或调用 `auth.api.*`。
- **`modules/authz`**：独占 `sys_user_roles`、`sys_role_permissions`、`sys_role_departments` 聚合查询与越权校验（`loadUserAuthzSnapshot`、`loadRoleBindingsByRoleId`、`findActiveSuperAdminUserIds`、`findUserIdsBoundToDeptCustomRoles`、`verifyTargetUserGovernable`）。其他模块复用这些导出函数，禁止跨模块直连 RBAC 关联表。
- **`modules/events`**：独占 Redis Pub/Sub 实时 SSE 推送（`eventHub`）。

## 路由、鉴权与查询规范

- **路由守卫与上下文**：所有受保护端点通过 `runtime.protect(...)` 统一声明 `permission`、`audit`、`rateTier` 与 `allowImpersonationEscape`；在 Handler 内使用 `requireAuthContext(c)` 和 `requireAuthzContext(c)` 获取身份与权限快照，禁止使用 `c.get("auth")!` 非空断言。
- **反越权与五级 Data Scope**：所有针对目标 **User** 的修改、封禁、重置密码、模拟登录（**Impersonation**）或强退会话操作，先调用 `verifyTargetUserGovernable(db, targetUserId, actor)` 完成存在性、数据范围与反提权四步校验。
- **`ILIKE` 安全转义**：所有基于用户输入构造的 `ilike(...)` 模糊查询统一调用 `@workspace/db` 的 `toContainsLikePattern(...)`，禁止手拼 `` `%${keyword}%` ``。
- **Audit Diff 闭环**：所有写操作（增/改/删/发布/撤回/刷新缓存/强退会话）在 Service 内调用 `AsyncLocalStorage` 驱动的 `recordAuditDiff(diff)`（`src/middlewares/audit.ts`），不再在 Route 与 Service 间透传 `onAuditDiff` 回调。写库后、触发 Redis/SSE 等后置副作用前记录 Diff；敏感键值经脱敏后记录；富文本实体（如 **Notice**）仅记录轻量摘要（`id`、`title`、`status`、`excerpt` 等），避免完整 AST 写入审计表造成膨胀。
- **环境加载统一**：服务入口与 CLI 脚本统一使用 `src/env.ts` 的按角色环境解析器（`loadAndParseApiEnv()`、`loadAndParseWorkerEnv()`、`loadAndParseSeedEnv()`）。

## Redis 命名空间与提交后失效

- **命名空间注册**：新增 Redis 键前缀必须先注册到 `src/lib/redis-namespaces.ts`（`REDIS_KEY_PREFIXES` 与 `REDIS_NAMESPACES`），确保缓存监控脱敏、不透明句柄（`requireOpaqueHandle`）与前缀清理策略统一受控；业务 JSON 缓存统一通过 `createRedisJsonCache`（`src/lib/redis.ts`）读写。
- **提交后失效（post-commit）**：凡影响 **Authorization Snapshot** 的数据库写操作（角色、权限、部门、用户调岗/赋权）必须包裹在 `authzService.withTransaction(async (tx, invalidate) => ...)` 中，通过 `invalidate` 队列登记受影响用户/角色/子树，确保事务提交后才失效 Redis，回滚时不触碰缓存。涉及级联删除前先在事务内捕获受影响 `userId` 再调用 `invalidate.users(...)`。

## 完成标准

- 仅 `src/modules/sessions/` 内存在 `schema.session.token` 访问；所有 `ilike(` 均经 `toContainsLikePattern` 转义。
- `./node_modules/.bin/oxlint --type-aware apps/api/src` 零警告零错误，且 `./node_modules/.bin/tsc -p apps/api/tsconfig.json --noEmit` 通过。
- 受影响的 `src/*.integration.test.ts` 通过；若改动了路由路径或 Zod OpenAPI schema，`pnpm openapi:check` 零漂移。
