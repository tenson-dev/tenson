# `apps/api` 后端编码与模块边界规范

## 模块表与 Schema 归属（单点真相）

- **`modules/sessions`**：负责原生 **Session**、密码与找回凭证，维护 `currentSessionResponseSchema`（`src/modules/sessions/schema.ts`）。仅该模块读写 `sys_sessions.token_hash` 与 `sys_password_reset_tokens.token_hash`。其他模块通过 `sessionGovernance` 撤销会话。初次鉴权、在线监控和过期清理共用 `activeSession()`，治理写入先锁 **User** 再锁 **Session**。Argon2id 在事务外计算，自助改密在锁内校验密码摘要未改变。
- **`modules/authz`**：独占 `sys_user_roles`、`sys_role_permissions`、`sys_role_departments` 聚合查询与越权校验（`loadUserAuthzSnapshot`、`loadRoleBindingsByRoleId`、`findActiveSuperAdminUserIds`、`findUserIdsBoundToDeptCustomRoles`、`verifyTargetUserGovernable`）。其他模块复用这些导出函数，禁止跨模块直连 RBAC 关联表。
- **`modules/events`**：独占 Redis Pub/Sub 实时 SSE 推送（`eventHub`）。

## 路由、鉴权与查询规范

- **认证 HTTP 入口**：登录、登出及密码找回由 Hono OpenAPI 显式声明。Hono 处理可信来源、限流、CAPTCHA 和错误响应，认证路由经 `sessionGovernance` 校验凭证，以 PostgreSQL 为权威存储，签发、续期与撤销 **Session**，通过 `Set-Cookie` 传递会话 Cookie。API 以 `AUTH_SECRET` 派生凭证摘要，以 `APP_URL` 的协议决定 Cookie 名称和属性。
- **OpenAPI 声明与挂载**：模块在 `route.ts` 顶层声明 `createRoute(...)` 契约并导出契约列表，在路由工厂内绑定中间件和处理函数。`src/app-routes.ts` 把每个模块的契约列表和工厂一同注册。静态导出遍历契约，在线 `/doc` 使用运行期注册结果，两者由集成测试验证一致。
- **运行期资源归属**：`createAppWithRuntime` 返回 `close()`，HTTP 宿主与测试在关闭时调用它。`createBackgroundRuntime` 创建共享的缓存、文件存储与队列，并按 Export Job、Scheduled Job、SSE、对象存储的顺序关闭。
- **路由守卫与上下文**：所有受保护端点通过 `runtime.protect(...)` 统一声明 `permission`、`audit`、`rateTier` 与 `blockImpersonation`；在 Handler 内使用 `requireAuthContext(c)` 和 `requireAuthzContext(c)` 获取身份与权限快照，禁止使用 `c.get("auth")!` 非空断言。
- **反越权与五级 Data Scope**：目标 **User** 的修改、停用、重置密码、**Impersonation** 与强退通过 `verifyTargetUserGovernable` 校验存在性、范围与权限。变更路径通过 `lock: true` 在事务内先锁定 **User**，同时获取组织路径、角色绑定与权威 **Authorization Snapshot**。**Role** 变更与分配统一走 `assertRoleGovernableByActor`。
- **`ILIKE` 安全转义**：所有基于用户输入构造的 `ilike(...)` 模糊查询统一调用 `@workspace/db` 的 `toContainsLikePattern(...)`，禁止手拼 `` `%${keyword}%` ``。
- **已选型基础设施复用**：HTTP 基础设施优先用 Hono 内置（`hono/request-id`、`hono/body-limit`、`hono/combine`、`getConnInfo`）；限流与 Redis 遍历用 `rate-limiter-flexible` 与 `ioredis` `defineCommand`/`scanStream`/`hscan`/`sscan`；ZIP 校验、下载头、对象 Diff 与调度用 `fflate`、`content-disposition`、`microdiff`、`cron-parser` `.take()` 与 BullMQ `getJobScheduler`。
- **事务克制与防 N+1**：单条原子 SQL（如单条 `INSERT/DELETE ... RETURNING`）不包多余 `db.transaction`；批量校验优先 `inArray` 批量 SQL 或批次内缓存（如 `filterDeptIdsInDataScope`、`users/import.ts` 的 `roleGovernableCache`），避免循环逐条查库。
- **外部 I/O、流式与导入导出安全**：S3 `deleteObjects` 必须校验 `output.Errors`（仅忽略 `NoSuchKey`）防止失败对象被误标 `CLEANED`；流式直传后置落库失败须补偿删除孤儿对象；Excel 导出统一按 OWASP 前缀（含 `=`、`+`、`-`、`@`、`\t`、`\r` 及前导空白/控制符）中和公式注入；SSE 写入前后显式检查 `stream.aborted || stream.closed` 并清理；外部 HTTP/邮件调用透传 `AbortSignal`。
- **幂等中间件边界**：`Idempotency-Key` 指纹须纳入 query string，跳过 `204`/`205`/`304` 无响应体与二进制响应缓存并及时释放锁。
- **Audit Diff 闭环**：Service 用 `src/middlewares/audit.ts` 的 `recordAuditDiff` 或 `recordCommittedAuditDiff` 向当前请求的审计上下文登记结构化差异。有 Redis 失效或 SSE 等后置副作用的治理操作在数据库事务提交后先调用 `recordCommittedAuditDiff`，再执行副作用。提前落盘的审计状态反映已提交的数据库操作，后续 HTTP 500 由请求日志记录。审计写库失败会记录结构化错误，业务响应继续返回。敏感键值经脱敏后记录。富文本实体（如 **Notice**）仅记录轻量摘要，包括 `id`、`title`、`status` 和 `excerpt`。
- **环境加载统一**：服务入口与 CLI 脚本统一使用 `src/env.ts` 的按角色环境解析器（`loadAndParseApiEnv()`、`loadAndParseWorkerEnv()`、`loadAndParseSeedEnv()`）。

## 请求级国际化与地区偏好

- 使用 `getRequestPreferences(c)` 读取有效 **Locale** 与 **Time Zone**，并通过 `createApiTranslator` / `createApiFormatter` 在当前请求或任务中生成文案。服务端词条置于 `src/i18n/messages/<Locale>/`，三个语种同步注册。
- `DomainError` 使用结构化词条键与参数，静态 Zod Schema 使用 `validationMessage` 标注业务校验。由统一错误处理器与 OpenAPI `defaultHook` 根据有效 **Locale** 翻译，保持粗粒度 `ErrorCode`。
- **Entity Translation** 统一经 `modules/translations/service.ts` 操作。在实体写入或删除的同一事务中更新译文，提交后再失效字典缓存。按编码缓存全部语种，响应中再按请求语种投影。
- 同步 Excel 使用请求偏好，异步 **Export Job** 入队时固化偏好，手动 **Scheduled Job** 入队时保存请求的 **Locale**。无请求上下文的任务和告警通过 `SettingsReader` 读取全局默认 **Locale** 与 **Time Zone**，**Scheduled Job** 的 Cron 调度固定为 UTC。

## Redis 命名空间与提交后失效

- **命名空间注册与 fail-open 缓存**：新增 Redis 键前缀必须先注册到 `src/lib/redis-namespaces.ts`（`REDIS_KEY_PREFIXES` 与 `REDIS_NAMESPACES`），确保缓存监控脱敏、不透明句柄（`requireOpaqueHandle`）与前缀清理策略统一受控；业务 JSON 缓存（含运行时配置读取）统一经 `createRedisJsonCache.getOrLoad`（`src/lib/redis.ts`）读写，保证 Redis 故障自动 fail-open 降级（与 fail-closed 的 AuthZ/Data Scope 区分）。
- **提交后失效（post-commit）**：凡影响 **Authorization Snapshot** 的数据库写操作（角色、权限、部门、用户调岗/赋权）必须包裹在 `authzService.withTransaction(async (tx, invalidate) => ...)` 中，通过 `invalidate` 登记受影响的 **User**。按 **Role** 或 **Department** 子树登记时，在事务内等待 `invalidate.role(...)` / `invalidate.deptSubtree(...)` 采集仍存在的绑定与路径。级联删除前采集受影响的 **User**，事务提交后先持久化 **Audit Log** Diff，再失效 Redis。组织树咨询锁由 **Department** 模块在自己的事务内获取。

- **留存 System Setting** 的留存范围、默认值和读取策略由 `@workspace/shared/settings` 的 `retention` 分组定义。日志清理使用 `SettingsReader.resolve` 直查 PostgreSQL 识别非法覆盖值，**Export Job** 复用带代际守卫的 Redis 读取。清理任务显式提供的留存天数优先于系统设置，日志保留天数为 0 时永久保留。

## 测试归属与运行条件

- 测试按行为放在包内 `tests`。独立规则归 `unit`，生产源码与进程入口约束归 `architecture`，真实应用请求和存储交互归 `integration`。同一业务的多个主题集中在模块目录，文件名只描述行为。
- `pnpm --filter api test:unit` 同时运行普通测试和架构约束，无需 Docker。`pnpm --filter api test:integration` 单独运行集成测试。只有集成项目初始化 PostgreSQL 和 Redis，使用真实对象存储的场景按需启动 RustFS。
- 容器、测试数据、内存存储和子进程入口归 `support`，不得从生产代码导入或导出测试实现。浏览器测试使用 `pnpm --filter api dev:e2e` 启动 `tests/support/start-e2e-api.ts`，配合 `pnpm --filter admin dev` 提供同源服务。

## 完成标准

- 仅 `src/modules/sessions/` 的生产代码访问两张认证表的 `token_hash`。所有 `ilike(` 均经 `toContainsLikePattern` 转义。
- `./node_modules/.bin/oxlint --type-aware apps/api/src apps/api/tests` 零警告零错误，且 `./node_modules/.bin/tsc -p apps/api/tsconfig.json --noEmit` 通过。
- `pnpm --filter api test` 同时运行普通、架构和集成测试。若改动了路由路径或 Zod OpenAPI schema，`pnpm openapi:check` 零漂移。
