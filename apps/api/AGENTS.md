# `apps/api` 后端编码与模块边界规范

## 模块表与 Schema 归属（单点真相）

- **`modules/sessions`**：独占 `schema.session`（尤其是 `session.token`）、Better Auth 服务端引擎及其 `auth.api.*` 调用，并维护 `currentSessionResponseSchema`（`src/modules/sessions/schema.ts`）。其他模块通过 `sessionGovernance` 方法操作会话（如 `findActiveSessionSummaryById`、`listActiveSessionSummariesByUser`、`isSessionImpersonatedBy`、`revokeActiveSessionById`、`revokeUserSessions`），禁止在其他模块直接查询 `schema.session.token` 或调用 `auth.api.*`。
- **`modules/authz`**：独占 `sys_user_roles`、`sys_role_permissions`、`sys_role_departments` 聚合查询与越权校验（`loadUserAuthzSnapshot`、`loadRoleBindingsByRoleId`、`findActiveSuperAdminUserIds`、`findUserIdsBoundToDeptCustomRoles`、`verifyTargetUserGovernable`）。其他模块复用这些导出函数，禁止跨模块直连 RBAC 关联表。
- **`modules/events`**：独占 Redis Pub/Sub 实时 SSE 推送（`eventHub`）。

## 路由、鉴权与查询规范

- **认证 HTTP 入口**：登录、登出及密码找回由 Hono OpenAPI 显式声明。Hono 处理可信来源、限流、CAPTCHA 和错误响应，认证路由经 `sessionGovernance` 调用服务端引擎。涉及 Cookie 的接口转发 `Set-Cookie`。禁止挂载 Better Auth 原生 HTTP Handler。
- **路由守卫与上下文**：所有受保护端点通过 `runtime.protect(...)` 统一声明 `permission`、`audit`、`rateTier` 与 `allowImpersonationEscape`；在 Handler 内使用 `requireAuthContext(c)` 和 `requireAuthzContext(c)` 获取身份与权限快照，禁止使用 `c.get("auth")!` 非空断言。
- **反越权与五级 Data Scope**：所有针对目标 **User** 的修改、封禁、重置密码、模拟登录（**Impersonation**）或强退会话操作，先调用 `verifyTargetUserGovernable(db, targetUserId, actor)` 完成存在性、数据范围与反提权四步校验；事务内加锁更新/删除（如 `users/service.ts`）通过单次 `FOR UPDATE OF "user"` 联合查询（含 `inScope` 与 `deptPath`）传入 `knownTargetUser` + `skipScopeCheck`，避免重复查表。
- **`ILIKE` 安全转义**：所有基于用户输入构造的 `ilike(...)` 模糊查询统一调用 `@workspace/db` 的 `toContainsLikePattern(...)`，禁止手拼 `` `%${keyword}%` ``。
- **已选型基础设施复用**：HTTP 基础设施优先用 Hono 内置（`hono/request-id`、`hono/body-limit`、`hono/combine`、`getConnInfo`）；限流与 Redis 遍历用 `rate-limiter-flexible` 与 `ioredis` `defineCommand`/`scanStream`/`hscan`/`sscan`；ZIP 校验、下载头、对象 Diff 与调度用 `fflate`、`content-disposition`、`microdiff`、`cron-parser` `.take()` 与 BullMQ `getJobScheduler`。
- **事务克制与防 N+1**：单条原子 SQL（如单条 `INSERT/DELETE ... RETURNING`）不包多余 `db.transaction`；批量校验优先 `inArray` 批量 SQL 或批次内缓存（如 `findFirstOutOfScopeDeptId`、`users/import.ts` 的 `roleGovernableCache`），避免循环逐条查库。
- **外部 I/O、流式与导入导出安全**：S3 `deleteObjects` 必须校验 `output.Errors`（仅忽略 `NoSuchKey`）防止失败对象被误标 `CLEANED`；流式直传后置落库失败须补偿删除孤儿对象；Excel 导出统一按 OWASP 前缀（含 `=`、`+`、`-`、`@`、`\t`、`\r` 及前导空白/控制符）中和公式注入；SSE 写入前后显式检查 `stream.aborted || stream.closed` 并清理；外部 HTTP/邮件调用透传 `AbortSignal`。
- **幂等中间件边界**：`Idempotency-Key` 指纹须纳入 query string，跳过 `204`/`205`/`304` 无响应体与二进制响应缓存并及时释放锁。
- **Audit Diff 闭环**：所有写操作（增/改/删/发布/撤回/刷新缓存/强退会话）在 Service 内调用 `AsyncLocalStorage` 驱动的 `recordAuditDiff(diff)`（`src/middlewares/audit.ts`），不再在 Route 与 Service 间透传 `onAuditDiff` 回调。写库后、触发 Redis/SSE 等后置副作用前记录 Diff；敏感键值经脱敏后记录；富文本实体（如 **Notice**）仅记录轻量摘要（`id`、`title`、`status`、`excerpt` 等），避免完整 AST 写入审计表造成膨胀。
- **环境加载统一**：服务入口与 CLI 脚本统一使用 `src/env.ts` 的按角色环境解析器（`loadAndParseApiEnv()`、`loadAndParseWorkerEnv()`、`loadAndParseSeedEnv()`）。

## 请求级国际化与地区偏好

- 使用 `getRequestPreferences(c)` 读取有效 **Locale** 与 **Time Zone**，并通过 `createApiTranslator` / `createApiFormatter` 在当前请求或任务中生成文案。服务端词条置于 `src/i18n/messages/<Locale>/`，三个语种同步注册。
- `DomainError` 使用结构化词条键与参数，静态 Zod Schema 使用 `validationMessage` 标注业务校验。由统一错误处理器与 OpenAPI `defaultHook` 根据有效 **Locale** 翻译，保持粗粒度 `ErrorCode`。
- **Entity Translation** 统一经 `modules/translations/service.ts` 操作。在实体写入或删除的同一事务中更新译文，提交后再失效字典缓存。按编码缓存全部语种，响应中再按请求语种投影。
- 同步 Excel 使用请求偏好，异步 **Export Job** 入队时固化偏好。无请求上下文的任务告警使用部署默认 `APP_DEFAULT_LOCALE` 和 `APP_DEFAULT_TIMEZONE`，**Scheduled Job** 的 Cron 调度固定为 UTC。

## Redis 命名空间与提交后失效

- **命名空间注册与 fail-open 缓存**：新增 Redis 键前缀必须先注册到 `src/lib/redis-namespaces.ts`（`REDIS_KEY_PREFIXES` 与 `REDIS_NAMESPACES`），确保缓存监控脱敏、不透明句柄（`requireOpaqueHandle`）与前缀清理策略统一受控；业务 JSON 缓存（含运行时配置读取）统一经 `createRedisJsonCache.getOrLoad`（`src/lib/redis.ts`）读写，保证 Redis 故障自动 fail-open 降级（与 fail-closed 的 AuthZ/Data Scope 区分）。
- **提交后失效（post-commit）**：凡影响 **Authorization Snapshot** 的数据库写操作（角色、权限、部门、用户调岗/赋权）必须包裹在 `authzService.withTransaction(async (tx, invalidate) => ...)` 中，通过 `invalidate` 队列登记受影响用户/角色/子树，确保事务提交后才失效 Redis，回滚时不触碰缓存。涉及级联删除前先在事务内捕获受影响 `userId` 再调用 `invalidate.users(...)`。

## 完成标准

- 仅 `src/modules/sessions/` 内存在 `schema.session.token` 访问；所有 `ilike(` 均经 `toContainsLikePattern` 转义。
- `./node_modules/.bin/oxlint --type-aware apps/api/src` 零警告零错误，且 `./node_modules/.bin/tsc -p apps/api/tsconfig.json --noEmit` 通过。
- 受影响的 `src/*.integration.test.ts` 通过；若改动了路由路径或 Zod OpenAPI schema，`pnpm openapi:check` 零漂移。
