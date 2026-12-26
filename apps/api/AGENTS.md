# `apps/api` 后端编码与模块边界规范

## 模块表与 Schema 归属（单点真相）

- **`modules/sessions`**：负责原生 **Session**、密码与找回凭证，维护 `currentSessionResponseSchema`（`src/modules/sessions/schema.ts`）。`mfa/` 管理 **MFA Factor** 与 **Recovery Code**。仅该模块读写 `sys_sessions.token_hash` 与 `sys_password_reset_tokens.token_hash`。其他模块通过 `sessionGovernance` 撤销会话。初次鉴权、在线监控和过期清理共用 `activeSession()`，治理写入先锁 **User** 再锁 **Session**。Argon2id 在事务外计算，自助改密在锁内校验密码摘要未改变。
- **`modules/authz`**：独占 RBAC 关联表的读写与越权校验。`bindings.ts` 集中处理 **User** 与 **Role**、**Role** 与 **Permission**、**Role** 与 **Department** 的绑定。业务模块将当前事务传给写入函数，确保实体和绑定一起提交或回滚。`pnpm check` 通过 `tests/architecture` 检查模块边界。
- **`modules/events` 与 `modules/domain-events`** 前者独占 Redis Pub/Sub 实时 SSE 推送（`eventHub`）。后者在事务提交后将类型化 **Domain Event** 分发给进程内订阅者，包括 **Outbound Webhook**。
- **`modules/configs` 与 `modules/settings`** 前者管理 **System Config** 的持久化值与缓存。后者依据代码声明的 **System Setting** 提供类型校验、默认值和分组访问。
- **`modules/excel`、`modules/exports` 与 `modules/imports`** 分别负责工作簿读写与格式安全、导出授权与 **Export Job**、导入校验与写入及 **Import Error Report**。业务定义统一在 `src/lib/runtime/excel-modules.ts` 装配。
- **`modules/storage`、`modules/attachments` 与 `modules/agent/attachments`** 分别管理 **File** 的上传、扫描、配额与清理，业务记录的 **Attachment Reference** 与可见性，以及聊天草稿、消息引用和衍生资源。**Knowledge Document** 的可见性由 `modules/agent/knowledge` 声明。业务引用和依赖引用在 `src/lib/runtime/attachments.ts` 注册，草稿策略和资源贡献者在 `src/lib/runtime/storage.ts` 装配。新增对象前缀须在 `background-runtime.ts` 接入巡检，通用模块不得导入 Agent 或读取其表。

## 路由、鉴权与查询规范

- **认证 HTTP 入口**：登录、登出及密码找回由 Hono OpenAPI 显式声明。Hono 处理可信来源、限流、CAPTCHA 和错误响应，认证路由经 `sessionGovernance` 校验凭证，以 PostgreSQL 为权威存储，签发、续期与撤销 **Session**，通过 `Set-Cookie` 传递会话 Cookie。API 以 `AUTH_SECRET` 派生凭证摘要，以 `APP_URL` 的协议决定 Cookie 名称和属性。
- **OpenAPI 声明与挂载**：模块在 `route.ts` 顶层声明 `createRoute(...)` 契约并导出契约列表，在路由工厂内绑定中间件和处理函数。`src/app-routes.ts` 把每个模块的契约列表和工厂一同注册。静态导出遍历契约，在线 `/doc` 使用运行期注册结果，两者由集成测试验证一致。
- **运行期资源归属**：`createAppWithRuntime` 返回 `close()`，HTTP 宿主与测试在关闭时调用它。`createBackgroundRuntime` 创建共享的缓存、文件存储与队列，并按 Export Job、Scheduled Job、邮件队列、SSE、对象存储的顺序关闭。
- **路由守卫与上下文**：所有受保护端点通过 `runtime.protect(...)` 统一声明 `permission`、`audit`、`rateTier` 与 `blockImpersonation`；在 Handler 内使用 `requireAuthContext(c)` 和 `requireAuthzContext(c)` 获取身份与权限快照，禁止使用 `c.get("auth")!` 非空断言。
- **反越权与五级 Data Scope**：目标 **User** 的修改、停用、重置密码、**Impersonation** 与强退通过 `verifyTargetUserGovernable` 校验存在性、范围与权限。变更路径通过 `lock: true` 在事务内先锁定 **User**，同时获取组织路径、角色绑定与权威 **Authorization Snapshot**。**Role** 变更与分配统一走 `assertRoleGovernableByActor`。
- **关键词查询** 用 `matchesKeyword` 按字面量匹配。多个表达式需要复用同一模式时，用 `toContainsLikePattern` 构造。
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

- **命名空间注册与 fail-open 缓存**：新增 Redis 键前缀必须先注册到 `src/lib/redis/namespaces.ts`（`REDIS_KEY_PREFIXES` 与 `REDIS_NAMESPACES`），确保缓存监控脱敏、不透明句柄（`requireOpaqueHandle`）与前缀清理策略统一受控；业务 JSON 缓存（含运行时配置读取）统一经 `createRedisJsonCache.getOrLoad`（`src/lib/redis/client.ts`）读写，保证 Redis 故障自动 fail-open 降级（与 fail-closed 的 AuthZ/Data Scope 区分）。
- **提交后失效（post-commit）**：凡影响 **Authorization Snapshot** 的数据库写操作（角色、权限、部门、用户调岗/赋权）必须包裹在 `authzService.withTransaction(async (tx, invalidate) => ...)` 中，通过 `invalidate` 登记受影响的 **User**。按 **Role** 或 **Department** 子树登记时，在事务内等待 `invalidate.role(...)` / `invalidate.deptSubtree(...)` 采集仍存在的绑定与路径。级联删除前采集受影响的 **User**，事务提交后先持久化 **Audit Log** Diff，再失效 Redis。组织树咨询锁由 **Department** 模块在自己的事务内获取。

- **留存 System Setting** 的留存范围、默认值和读取策略由 `@tenson/shared/settings` 的 `retention` 分组定义。日志清理使用 `SettingsReader.resolve` 直查 PostgreSQL 识别非法覆盖值，**Export Job** 复用带代际守卫的 Redis 读取。清理任务显式提供的留存天数优先于系统设置，日志保留天数为 0 时永久保留。

## 测试归属与运行条件

- 测试按行为放在包内 `tests`。独立规则归 `unit`，生产源码与进程入口约束归 `architecture`，真实应用请求和存储交互归 `integration`。同一业务的多个主题集中在模块目录，文件名只描述行为。
- `pnpm --filter @tenson/api test:unit` 同时运行普通测试和架构约束，无需 Docker。`pnpm --filter @tenson/api test:integration` 单独运行集成测试。只有集成项目初始化 PostgreSQL 和 Redis，使用真实对象存储的场景按需启动 RustFS。
- 容器、测试数据、内存存储和子进程入口归 `tests/support`。浏览器测试通过 `pnpm --filter @tenson/api dev:e2e` 和 `pnpm --filter @tenson/admin dev` 启动同源服务。

## 完成标准

- **局部逻辑 / 单模块改动**：优先运行对应测试文件（`pnpm --filter @tenson/api test:unit <path>`；仅在涉及事务提交、持久化、审计或缓存失效时跑对应 `pnpm --filter @tenson/api test:integration <path>`）与 `pnpm --filter @tenson/api typecheck`，不默认触发全量集成测试。
- **跨模块改动、权限/事务基础层调整或提交前验证**：运行 `pnpm --filter @tenson/api test` 验证普通、架构和集成测试。事务提交、审计和缓存失效的先后顺序由集成测试验证。
