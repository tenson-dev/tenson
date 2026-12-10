# Spec: 移除 Better Auth 并构建原生 Cookie Session + Argon2id 认证层（Native Cookie Session AuthN）

Status: ready-for-agent
Depends on: 02-auth-and-session-governance, 05-audit-logs-and-api-security, 06-realtime-sse-and-monitor, 07-async-jobs-and-scheduler, 09-observability-scaffolding-and-delivery, unified-hono-auth-boundary, account-center-and-security, log-retention-cleanup
Related ADRs: ADR-0001, ADR-0002, ADR-0004, ADR-0005, ADR-0006, ADR-0008, ADR-0009, ADR-0011

## Problem Statement

在认证 HTTP 入口与前端客户端统一收口至 Hono OpenAPI 和 `@workspace/api-client` 之后，Better Auth 已退化为仅在 `apps/api` 进程内调用的半透明黑盒引擎，继续保留它反而持续制造架构摩擦、胶水代码与隐性安全负担：

1. **多 Role RBAC 与 Better Auth 单角色模型正面冲突**：Better Auth 的 `admin()` 插件只识别单字符串列 `role`，为防止它错误拦截拥有自定义多 **Role** 权限的非 **Super Admin** 操作员，代码被迫把普通用户角色也赋予内置管理权限集，同时让 `banUser`、`setUserPassword`、`revokeUserSession`、`impersonateUser` 等所有内部治理方法层层透传 HTTP `headers`，只为让引擎重复解析 Cookie。
2. **事务边界割裂，被迫依赖内部私有 API 与手动补偿**：自助改密需要依赖 Better Auth 未公开稳定的内部事务上下文补丁与前置 Hook 禁用刷新，才能与 `FOR UPDATE` 行锁及删除其他 **Session** 跑在同一事务中；创建 **User** 无法把加密手机号与 **Role** 绑定纳入同一数据库事务，只能在失败时手动执行补偿删除；批量导入早已绕开引擎直接写表，形成双套创建路径。
3. **冗余的 Redis 二级会话存储带来复杂胶水与暴露面**：为了维持零窗口 **Session** 撤销，鉴权中间件每次请求原本就会查一次 PostgreSQL 权威记录；Redis `ba:` 二级存储既没有省下数据库查询，又被迫维护两段 Lua 脚本（含防并发刷新复活已撤销 **Session** 的墓碑键）、硬编码内部 `active-sessions-*` 键清理与降级删库兜底，还把高敏会话数据暴露进了 Redis 与缓存监控。
4. **表结构冗余、凭证落库形态偏弱且安全闭环存在缺口**：数据库残留 5 个业务从未读取的 Better Auth 字段、几乎空置的 `account` OAuth 列以及缺少外键约束的 `verification` 表，且 `"user"` 为 PostgreSQL 保留字；活跃 **Session** 凭证以明文存库；密码沿用硬编码参数的 `scrypt` 而不是自描述的 Argon2id；管理员重置密码不会同步撤销目标 **User** 的活跃 **Session**。

## Solution

彻底移除 `better-auth` 与 `@better-auth/core` 依赖，在 `apps/api` 的 `sessions` 模块内部构建零外部认证框架依赖的原生服务端 Cookie **Session** 认证层，并同步完成运行基线升级与数据模型瘦身（详见 ADR-0011）：

1. **升级 Node 24 LTS 基线并采用原生 Argon2id**：将全仓运行基线、容器镜像、CI 与构建目标升级至 Node 24 LTS（`>=24.10.0`），直接使用标准库异步 `node:crypto.argon2`（`argon2id`）与自描述 PHC 字符串格式存储密码哈希，配套占位哈希防用户名枚举计时攻击与进程/批量导入并发上限保护。
2. **Auth Schema 彻底瘦身并统一 `sys_*` 命名**：通过增量数据库迁移重命名并精简为三张强约束表——`sys_users`（裁剪 5 个无用列、收紧 `username` 非空、内联 `password_hash`）、`sys_sessions`（明文凭证改为 `token_hash`、补齐 `impersonated_by` 与 `impersonator_session_id` 级联外键）和 `sys_password_reset_tokens`（替代 `verification` 并建立 `user_id` 级联外键），删除 `account` 与 `verification`。
3. **PostgreSQL 成为 Session 唯一权威源**：鉴权链路通过单次索引关联查询直接从 PostgreSQL 校验 **Session**、目标 **User** 及模拟操作员状态，彻底移除 Redis `ba:` 二级存储、Lua 墓碑脚本及缓存监控中的 `auth` 高敏命名空间；Redis 专注承担 **Authorization Snapshot**、限流、幂等、业务缓存、作业队列与 SSE Pub/Sub。
4. **单 Cookie 契约、单事务闭环与全链路安全补强**：环境变量收口为 `AUTH_SECRET`（移除 `BETTER_AUTH_SECRET` 与冗余的 `BETTER_AUTH_URL`），全站统一使用单枚 `HttpOnly` 会话 Cookie（`sid` / HTTPS 下 `__Host-sid`）和带域分离的 `HMAC-SHA256` 哈希落库；**Impersonation** 通过 `impersonator_session_id` 外键级联并在退出时轮转原 **Session** 哈希实现无明文恢复；管理员重置密码同步撤销目标全部活跃 **Session** 并推 SSE；新增每日内置 **Scheduled Job** 清理过期认证记录。

## User Stories

1. 作为后台 **User**，我希望在登录页提交 `username` 与密码后通过原生服务端认证完成登录，并获得 `HttpOnly`、`SameSite=Lax` 的 `sid`（HTTPS 生产环境为 `__Host-sid`）会话 Cookie，以便安全进入工作台且原有登录体验保持不变。
2. 作为后台 **User**，我希望登录时用户名大小写规范化规则与之前保持一致，输入错误密码、不存在的用户名或已被停用的身份时获得清晰一致的错误提示，且不存在的用户名不会通过响应耗时差异暴露给攻击者。
3. 作为后台 **User**，我希望正常持续使用系统时 **Session** 能在 7 天滑动有效期内无感续期（每 24 小时最多写库刷新一次），同时在达到自创建起 30 天的绝对上限后强制重新登录，以便在易用性与长期会话风险之间取得平衡。
4. 作为后台 **User**，我希望点击退出登录后当前 **Session** 立即从数据库删除且浏览器 Cookie 被清除；即使会话已提前过期或被管理员强退，退出接口仍能幂等返回成功并清理本地 Cookie，以便顺利回到登录页。
5. 作为后台 **User**，我希望在个人中心修改自身密码时，系统在单一事务内锁定当前身份与当前 **Session**、校验原密码并更新为 Argon2id 哈希；当勾选退出其他设备时，其他 **Session** 在同一事务内被撤销并通过 SSE 实时踢下线，而当前 **Session** 的 ID 与 SSE 连接保持不断开。
6. 作为后台 **User**，我希望在个人中心查看自己的活跃设备列表（不包含他人发起的 **Impersonation** 会话）并主动踢出某台或全部其他设备，被踢设备立即失效并收到实时下线通知，且禁止误踢当前会话。
7. 作为忘记密码的 **User**，我希望提交邮箱申请找回密码时接口始终返回统一匿名成功响应（不泄露邮箱是否存在或是否停用），若短时间内多次申请则自动作废此前未使用的旧重置链接，仅最新一次链接在 30 分钟内有效。
8. 作为找回密码的 **User**，我希望通过邮件片段链接提交新密码时，重置令牌被原子化单次消费（并发重复提交只有一次成功，其余返回链接已失效）；成功后密码立即更新为 Argon2id，我的全部历史 **Session** 立即失效并收到 SSE 通知。
9. 作为安全管理员，我希望如果某 **User** 在申请找回密码后、点击重置链接前被管理员停用，其在执行重置密码时也会被拒绝，以便停用状态在找回密码链路中同样严密生效。
10. 作为安全管理员，我希望数据库中绝不存储任何明文会话凭证或明文密码重置令牌，所有令牌均以高熵随机值签发，仅在数据库存储基于 `AUTH_SECRET` 域分离派生的 `HMAC-SHA256` 哈希，以便即使数据库只读泄露也无法劫持活跃 **Session** 或伪造密码重置。
11. 作为安全管理员，我希望 `AUTH_SECRET` 轮换后全站所有活跃 **Session** 与未消费重置链接立即失效，以便在密钥疑似泄露时具备一键应急熔断能力。
12. 作为安全管理员，我希望登录成功与登录失败（密码错误、用户不存在、用户停用、CAPTCHA 失败）都准确写入 **Login Log**；若登录成功时的 **Login Log** 写入失败，新建的 **Session** 会在同一数据库事务内回滚且绝不签发 Cookie。
13. 作为具备授权的管理员，我希望创建新 **User** 时，基础身份、Argon2id 密码哈希、加密手机号与初始 **Role** 绑定在单一数据库事务内原子提交，彻底消除先建用户再手动补偿删除的脆弱窗口。
14. 作为具备授权的管理员，我希望在重置目标 **User** 密码后，系统在同一事务内更新密码哈希并立即撤销目标 **User** 的全部活跃 **Session**（含其作为操作员发起的 **Impersonation** 会话）且推送 SSE 强制下线通知，以便被盗或交接账号的旧会话无法继续操作。
15. 作为具备授权的管理员，我希望停用、删除目标 **User** 或在在线监控中踢出指定/全部 **Session** 时，撤销操作在数据库事务内立即生效且零缓存窗口延迟，下一次受保护请求立刻返回 `401`/`403` 并向受影响终端推送 SSE 事件。
16. 作为具备授权的操作员，我希望发起 **Impersonation** 后浏览器仍仅持有一枚会话 Cookie，模拟 **Session** 固定有效期 1 小时且绝不滑动续期，模拟期间不污染 **Login Log**，且对个人中心写接口保持只读拦截、保留操作员自身的 **Locale** 与 **Time Zone**。
17. 作为正在执行 **Impersonation** 的操作员，我希望在结束模拟时通过退出模拟接口在单事务内校验我的原 **Session** 仍有效且我自身未被停用，随后销毁模拟 **Session**、轮转原 **Session** 凭证（同时保持原 `session.id` 连续以维持 SSE 与 **Audit Log** 一致性）并无缝恢复我的原会话。
18. 作为安全管理员，我希望无论目标 **User** 还是正在执行 **Impersonation** 的操作员被停用、删除，抑或操作员的原 **Session** 被强退，所有相关活跃 **Session**（含指向目标或由操作员发起的模拟 **Session**）均通过数据库外键级联或同事务删除立即彻底清零并推送 SSE 下线，被停用目标名下不残留任何仅供逃生的半活会话记录，受影响的操作员直接重新登录自身账号即可。
19. 作为具备批量导入权限的管理员，我希望通过 Excel 批量导入 **User** 时，所有初始密码统一使用 Argon2id 哈希且并发度受限为 `4` 以避免内存尖刺，导入记录直接写入 `sys_users` 与 `sys_user_roles` 单事务提交，导入后的活跃 **User** 可立即正常登录。
20. 作为系统运维工程师，我希望系统提供内置 **Scheduled Job** `cleanup-expired-auth-records` 并由初始化种子默认注册每日清理计划，按批次安全清理已过期的 `sys_sessions` 与 `sys_password_reset_tokens` 记录，同时在 **Job Log** 中输出清理摘要且绝不误删活跃记录。
21. 作为系统运维工程师，我希望缓存监控不再包含高敏的 Redis `auth`（`ba:`）会话命名空间，彻底消除运维误清空会话缓存或会话数据驻留 Redis 的风险，而 **Authorization Snapshot**、字典、配置、限流、幂等与任务队列缓存监控继续正常工作。
22. 作为平台部署工程师，我希望环境变量彻底去除 `BETTER_AUTH_SECRET` 与冗余的 `BETTER_AUTH_URL`，统一收敛为 `AUTH_SECRET` 与 `APP_URL`（及可选 `TRUSTED_ORIGINS`），且日志与 Sentry 脱敏规则同步覆盖 `AUTH_SECRET` 与 `sid` / `__Host-sid` Cookie。
23. 作为平台架构师，我希望全仓库 `apps/*` 与 `packages/*` 不再存在任何 `better-auth` 或 `@better-auth/core` 依赖、导入与运行期适配代码，所有内部会话治理方法不再透传冗余的 HTTP `headers` 参数，且由自动化架构守卫测试长期防止回流。
24. 作为全栈开发者，我希望全仓容器镜像、CI 流水线、构建目标、TypeScript 类型基线、OpenAPI 静态契约、架构文档与文档站内容同步更新至 Node 24 LTS 与原生认证架构，且保持全部现有业务端点的对外路径与核心响应语义稳定。

## Implementation Decisions

### 1. 运行时基线升级（Node 24 LTS）

- 将仓库根工程引擎约束提升至 Node 24 LTS（`>=24.10.0`，确保原生稳定提供异步 `node:crypto.argon2`）。
- 同步升级工作区共享目录中的 `@types/node` 至 v24、服务端与共享包打包目标至 `node24`、生产与构建容器基础镜像至 `node:24-alpine`、CI 流水线 Node 版本至 `24`，以及仓库 README 与文档站环境要求说明。
- 生产容器继续保持 `--ignore-scripts` 与零原生插件编译约束，不引入 `argon2`、`@node-rs/argon2` 或任何第三方密码学库。

### 2. Auth Schema 彻底瘦身与增量迁移（`0017`）

- 在 `packages/db` 数据层新增增量 SQL 迁移（保持 `0000`–`0016` 迁移历史完整），将认证模型重构为三张与全库风格一致的 `sys_*` 表，并同步将 Drizzle Schema 导出符号统一为 `sysUsers`、`sysSessions`、`sysPasswordResetTokens`：
  - **`sys_users`**（由原 `"user"` 重命名，自动保留全库 11 处既有外键引用）：
    - 删除 5 个 Better Auth 遗留列：`email_verified`、`image`、`display_username`、`role`、`ban_expires`。
    - 收紧 `username` 为 `NOT NULL`（继续保持唯一约束）。
    - 新增 `password_hash`（`text NOT NULL`）直接承载 Argon2id PHC 字符串。
    - 升级本地旧库时保留 **User** 行、角色绑定与全部业务关联。旧密码失效，已有 **User** 通过邮箱找回或管理员重置重新设密。新库通过 seed 直接创建 Argon2id 密码。
    - 保留全部业务与治理列：`id`（`text` PK）、`name`、`email`（unique）、`banned`（`boolean NOT NULL DEFAULT false`）、`ban_reason`、`dept_id`、`phone_encrypted`、`phone_hash`、`created_by`、`created_at`、`updated_at`（以及既有业务索引）。
  - **`sys_sessions`**（由原 `session` 重命名）：
    - 迁移期间清空历史 Better Auth 会话行（强制重登一次）。
    - 将原明文 `token` 列替换为 `token_hash`（`text NOT NULL UNIQUE`），仅存 `HMAC-SHA256` 十六进制摘要。
    - 为 `impersonated_by` 补齐外键约束 `REFERENCES sys_users(id) ON DELETE CASCADE`（保留非空部分索引）。
    - 新增 `impersonator_session_id`（`text NULL REFERENCES sys_sessions(id) ON DELETE CASCADE`）并建立非空部分索引，用于将模拟会话与发起它的操作员原会话强绑定。
    - 新增 `expires_at` 索引以支撑定时过期清理分批扫描。
  - **`sys_password_reset_tokens`**（替代并删除 `verification`）：
    - 字段包含 `id`（`text` PK）、`user_id`（`text NOT NULL REFERENCES sys_users(id) ON DELETE CASCADE`）、`token_hash`（`text NOT NULL UNIQUE`）、`expires_at`（`timestamptz NOT NULL`）、`created_at`（`timestamptz NOT NULL DEFAULT now()`），并建立 `user_id` 与 `expires_at` 索引。
  - **彻底删除 `account` 与 `verification` 表**。
- 新建 **User**、**Session** 与重置令牌的主键统一使用标准库 `crypto.randomUUID()`（保持 `text` 类型，与既有所有表外键和 Zod ID 校验完全兼容）。

### 3. 原生密码与令牌安全原语（封装于 `apps/api` 的 `sessions` 模块）

- **Argon2id 密码模块**：
  - 基于标准库 `node:crypto.argon2`（异步，执行于 libuv 线程池）实现 `hashPassword` 与 `verifyPassword`，采用 OWASP 推荐基线参数：`memory = 19456` KiB（19 MiB）、`passes = 2`、`parallelism = 1`、`tagLength = 32`、16 字节随机盐。
  - 编码为标准自描述 PHC 字符串格式 `` `$argon2id$v=19$m=19456,t=2,p=1$<salt_b64_no_pad>$<hash_b64_no_pad>` ``；校验时从 PHC 字符串解析算法与参数，并使用 `crypto.timingSafeEqual` 进行常时间比较，不保留旧 `scrypt` 过渡兼容分支。
  - 提供进程内预计算的占位 Argon2id 哈希：登录时当目标 `username` 不存在时仍执行一次等效校验，抹平「用户不存在」与「密码错误」的响应时间差。
  - 在密码模块内部维护进程级异步并发信号量（上限 `4`），并将 Excel 批量导入模块的 `PASSWORD_HASH_CONCURRENCY` 从 `16` 调整为 `4`，限制并发登录洪峰或大批量导入时的峰值内存占用。
- **令牌生成与域分离哈希**：
  - 原始会话凭证与密码重置令牌均由 32 字节（256-bit）`crypto.randomBytes(32).toString("base64url")` 生成。
  - 落库前统一经 `HMAC-SHA256(AUTH_SECRET, "${purpose}:${rawToken}")` 派生 64 位十六进制 `token_hash`，以显式用途域标签（`"session"` 与 `"password-reset"`）防止两类凭证跨场景混用；更换 `AUTH_SECRET` 时所有现存 **Session** 与未消费重置链接立即自然失效。
- **单 Cookie 契约**：
  - 根据 `APP_URL` 协议决定 Cookie 名称与安全属性：HTTPS 环境使用 **`__Host-sid`**（强制 `Secure; HttpOnly; SameSite=Lax; Path=/`，不设置 `Domain`）；HTTP 本地/测试环境使用 **`sid`**（`HttpOnly; SameSite=Lax; Path=/`）。
  - 清理 Cookie 统一使用相同名称、空值、`Max-Age=0`、`Path=/` 与匹配的 `Secure`/`HttpOnly`/`SameSite=Lax`。
  - 保留严格模块封装不变量：`sys_sessions.token_hash` 与 `sys_password_reset_tokens.token_hash` 的一切读写、Cookie 编解码及密码原语仅限 `apps/api` 的 `sessions` 模块内部访问。

### 4. PostgreSQL 权威 Session 引擎与生命周期治理

- **彻底移除 Better Auth 与 Redis `ba:` 会话缓存**：
  - 从 `apps/api` 依赖中移除 `better-auth` 与 `@better-auth/core`；移除 `errors` 模块中的 Better Auth `APIError` 映射分支；移除 `sessions` 模块中的 Better Auth 引擎、事务注入补丁、前置 Hook、Lua 脚本与墓碑键。
  - 从 Redis 命名空间注册表与缓存监控服务移除 `auth`（`ba:`）命名空间及其前端特殊高风险提示分支，执行 `pnpm openapi:sync` 同步更新静态 OpenAPI 契约（`CacheNamespaceId` 联合类型不再包含 `"auth"`）。缓存监控的 `requireOpaqueHandle` 通用能力作为可复用基础设施保留。
- **单次索引鉴权与滑动续期**：
  - `readSession(headers)` 解析单枚会话 Cookie，派生 `token_hash` 后向 PostgreSQL 发起单次查询：联合读取 `sys_sessions`、目标 `sys_users`，并在 `impersonated_by IS NOT NULL` 时同查询左连接操作员 `sys_users` 状态（将原本中间件中第二次单独查询操作员 `banned` 的开销合并进同一次查询）。
  - 普通 **Session**（`impersonated_by IS NULL`）：有效期 7 天；当剩余时间不足 6 天（距上次刷新 ≥ 24 小时）且未达 `created_at + 30 天` 绝对上限时，将 `expires_at` 推进至 `min(now + 7d, created_at + 30d)` 并更新 `updated_at`，同步通过 `Set-Cookie` 续发新 `Max-Age`。超过绝对上限或已过期则直接视为无效会话。
  - **Impersonation** **Session**（`impersonated_by IS NOT NULL`）：固定有效期 1 小时，严禁滑动续期。
- **单事务登录与幂等登出**：
  - `POST /api/auth/sign-in` 在校验凭据通过且确认 **User** 未停用后，在同一 PostgreSQL 事务内插入 `sys_sessions` 与成功 **Login Log**，提交后签发单枚会话 Cookie；任一步失败整体回滚，彻底消除旧版手动删会话补偿逻辑。
  - `POST /api/auth/sign-out` 从 Cookie 计算 `token_hash` 并删除对应 `sys_sessions` 记录（若无 Cookie 或已过期则视作幂等无操作），始终返回 `200 { signedOut: true }` 与清理 Cookie 头；若数据库操作抛出异常则返回 `503` 且不伪造成功。
- **单 Cookie Impersonation 生命周期**：
  - `impersonateUser` 不再需要透传原始 HTTP `headers` 供第三方验权，直接接收已鉴权的 `actorSession`（含 `sessionId`、`userId`）与请求上下文（`ip`、`userAgent`）以及 `targetUserId`。在单事务内校验操作员当前 **Session** 仍有效、非嵌套模拟、目标存在且未停用后，写入模拟 `sys_sessions` 行（`impersonated_by = operatorUserId`、`impersonator_session_id = operatorSessionId`、`expires_at = now + 1h`），返回单枚新 `Set-Cookie`（不写 **Login Log**）。
  - `stopImpersonating` 在单事务内对当前模拟 **Session** 与关联原 **Session** 加行锁（`FOR UPDATE`），校验原 **Session** 存在且未过期、原操作员存在且未停用；通过后生成新原始会话凭证，更新原 **Session** 的 `token_hash` 与 `updated_at`（保持原 `session.id` 不变，且原会话本身遵循 7 天滑动 / 30 天绝对上限）、删除当前模拟 **Session**，返回恢复后的 `CurrentSessionDto` 与单枚新 `Set-Cookie`。若原 **Session** 缺失或已过期，统一返回 `400 "Unable to restore original operator session"`。同时移除鉴权中间件中的 `allowImpersonationEscape` / `allowBannedWhenImpersonating` 特例分支——目标 **User** 一旦停用即彻底清零其全部关联 **Session**，不再为停用用户保留逃生记录。
- **移除冗余 `headers` 透传并统一治理原子性**：
  - 精简 `SessionGovernanceService` 内部接口：`createUser`、`setUserPassword`、`banUser`、`unbanUser`、`revokeActiveSessionById`、`revokeUserSessions`、`purgeDeletedUserSessions` 不再接收 `headers` 参数（认证与越权治理完全由上层 `runtime.protect` 与 `verifyTargetUserGovernable` 负责）。
  - **创建 User（`users` 模块）**：在单一 `authzService.withTransaction` 事务内完成 `sys_users` 插入（含 `password_hash` 与加密手机号）及 `sys_user_roles` 绑定，彻底移除后置更新与手动补偿删除；`seed` 初始化脚本同样直接创建 `sys_users` 并绑定 `super_admin`，不再启动虚拟认证引擎。
  - **停用 User（`banUser`）**：在单事务内更新 `sys_users.banned = true` 与 `ban_reason`，同时通过单条 `DELETE FROM sys_sessions WHERE user_id = $1 OR impersonated_by = $1 RETURNING id, user_id, impersonated_by` 原子销毁其自有会话、指向该目标的模拟会话以及其作为操作员发起的模拟会话（被停用目标在 `sys_sessions` 中零残留）；提交后广播 SSE `session.revoked`，若存在正在模拟该目标的操作员则收到下线通知并重新登录自身账号。
  - **管理员重置密码（`setUserPassword`）**：在单事务内更新 `sys_users.password_hash` 并执行同等 `DELETE FROM sys_sessions WHERE user_id = $1 OR impersonated_by = $1 RETURNING id, user_id, impersonated_by`，提交后广播 SSE `session.revoked` 并记录审计。
  - **自助改密（`changeOwnPassword`）**：在普通 Drizzle 事务内对 `sys_users` 与当前 `sys_sessions` 行加 `FOR UPDATE` 锁，校验旧密码后更新 `password_hash`，按 `revokeOtherSessions` 在同事务内删除其他活跃自有 **Session**（保留当前 `session.id`），提交后推送 SSE。
  - **删除 User（`remove`）**：在事务内捕获待通知的活跃 `impersonationSessionIds` 后直接删除 `sys_users`（PostgreSQL 外键 `ON DELETE CASCADE` 自动在同事务内原子清理该 **User** 全部自有 **Session**、其发起的 **Impersonation** **Session** 以及未消费重置令牌）；提交后仅需做 SSE 广播，不再有任何 Redis 清理或删库兜底。
  - **强退单个/全部 Session**：`revokeActiveSessionById` 与 `revokeUserSessions` 直接对 `sys_sessions` 执行条件删除并利用 `ON DELETE CASCADE`（及显式 `OR impersonated_by = $1` 捕获）连带清理其发起的模拟会话，提交后推送 SSE。
- **密码找回闭环**：
  - `requestPasswordReset` 按规范化小写邮箱查询 `sys_users`；若存在且 `!banned`，在事务内先删除该 **User** 全部旧 `sys_password_reset_tokens` 再写入新记录（TTL 30 分钟），提交后异步通过邮件发送 `${APP_URL}/reset-password#token=${rawToken}`；无论是否命中均对外返回 `200 { accepted: true }`。
  - `resetPassword` 在单事务内通过原子语句 `DELETE FROM sys_password_reset_tokens WHERE token_hash = $1 AND expires_at > now() RETURNING user_id` 消费令牌（未命中则抛 `400 "重置链接已失效，请重新申请"`），锁定并复核目标 **User** 存在且 `!banned`（否则同样回滚并返回 `400`），更新 `sys_users.password_hash`，同事务删除该 **User** 全部自有及发起的模拟 **Session**；提交后记录脱敏审计并推送 SSE `session.revoked`。

### 5. 过期认证记录定时清理（Built-in Scheduled Job）

- 在内置 **Scheduled Job** 处理器注册表新增 **`cleanup-expired-auth-records`**（与 `cleanup-expired-logs` 同构）：
  - 支持可选参数 `batchSize`（默认 `1000`）、`maxDeletePerTable` 与 `dryRun`（默认 `false`），按 `expires_at <= now()` 分批删除过期的 `sys_sessions` 与 `sys_password_reset_tokens`，尊重 `AbortSignal` 与超时摘要回调，绝不删除任何活跃记录。
  - 在系统初始化 `seed` 中幂等注册默认每日凌晨执行（UTC）的系统定时任务，纳入既有的 **Job Log** 与运维监控体系。

### 6. 环境变量、脱敏规则、架构守卫与文档同步

- **环境变量收口**：在 `apps/api` 环境解析器、`.env.example`、生产 Compose 与 CI 配置中将 `BETTER_AUTH_SECRET` 替换为 `AUTH_SECRET`（保持最小 32 字符及生产禁用示例占位值校验），移除 `BETTER_AUTH_URL`；`trustedOrigins` 统一由 `APP_URL` 与可选逗号分隔 `TRUSTED_ORIGINS` 推导。
- **敏感信息脱敏**：在共享日志与 Sentry 脱敏清单中以 `AUTH_SECRET` 替换 `BETTER_AUTH_SECRET`，确保 `sid` / `__Host-sid` Cookie 头持续受脱敏保护。
- **全仓架构边界守卫与文档同步**：
  - 扩展既有静态架构守卫，断言全仓所有工作区包清单与源码中不存在 `better-auth` 与 `@better-auth/core`。
  - 同步更新后端/前端/数据层规范文档（`AGENTS.md`）、Caddy 注释、仓库 README 与 `apps/web` 文档站（架构、认证与会话、部署指南、缓存监控及技术栈/交互拓扑展示）。

## Testing Decisions

- **测试原则**：只测试系统对外可观察的行为边界（HTTP 状态码、OpenAPI 响应契约、`Set-Cookie` 签发与属性、PostgreSQL 落库与级联状态、Redis 键隔离、**Login Log** / **Audit Log** / SSE 事件、真实浏览器交互与静态打包边界），不针对内部私有函数或实现细节编写脆弱断言。
- **主测试接缝 — `ApiTestHarness`（`apps/api` 端到端 HTTP 集成测试，真实 PostgreSQL + Redis Testcontainers + 完整 Hono `app.request()`）**：
  - 更新 `ApiTestHarness` 脱离 Better Auth 引擎，直接装配原生 `SessionGovernanceService` 与用户创建夹具，覆盖以下行为回归与新增不变量：
    - **凭据登录与登出**：`POST /api/auth/sign-in` 签发 `sid`（HTTPS 配置下 `__Host-sid`）`HttpOnly; SameSite=Lax; Path=/` Cookie、数据库仅存 `token_hash` 不存明文、**Login Log** 落库异常时同事务回滚新建 **Session**、未知用户与错密码统一返回 `401`、停用用户返回 `403`、限流与 CAPTCHA 中间件行为不变；`POST /api/auth/sign-out` 立即吊销并幂等清理 Cookie。
    - **纯 PostgreSQL 权威与 Session 生命周期**：验证 Redis 中彻底不存在 `ba:` 键；验证普通 **Session** 在超过 24 小时阈值时滑动续期并重发 Cookie、未超过阈值不写库、超过 30 天绝对上限自动拒绝；验证管理员停用、单退、全退与删除 **User** 均立即令旧 Cookie 返回 `401`/`403` 并收到 SSE 推送。
    - **单 Cookie Impersonation**：验证仅签发单一会话 Cookie、模拟 **Session** 固定 1 小时不续期、不写 **Login Log**；验证正常退出模拟时原 **Session** 轮转 `token_hash` 且保持原 `session.id` 连续、旧模拟 Cookie 立即返回 `401`；验证原 **Session** 已失效时退出模拟返回 `400`；验证目标 **User** 或操作员被停用、或操作员原 **Session** 被强退时，模拟 **Session** 立即彻底删除并令后续请求（含退出模拟接口）返回 `401` 且收到 SSE 下线通知，受影响操作员可凭原凭据正常重新登录。
    - **密码全链路闭环**：验证自助改密在事务异常时整体回滚、成功时保活当前 `session.id` 并踢出其他设备；验证管理员 `POST /api/users/{id}/reset-password` 同步撤销目标全部活跃 **Session** 与其发起的模拟 **Session** 并推送 SSE；验证找回密码重复申请作废旧令牌、并发提交返回 `[200, 400]`、停用用户消费重置链接被拒、消费成功后撤销全部旧会话；验证 Excel 批量导入后活跃 **User** 可正常使用 Argon2id 密码登录。
    - **过期清理任务、缓存监控与环境校验**：通过 `JobHandlerRegistry` 集成接缝执行 `cleanup-expired-auth-records` 验证 `dryRun` 与真实分批清理行为及活跃记录保留；通过缓存监控与 Redis 命名空间测试验证 `auth` 命名空间彻底移除；通过环境解析测试验证 `AUTH_SECRET`、`APP_URL` 与 `TRUSTED_ORIGINS` 校验规则。
- **增量迁移接缝 — `packages/db` 数据库集成测试（真实 PostgreSQL Testcontainers）**：
  - 验证从 `0000` 顺序执行至 `0017` 的完整迁移链路可重复通过，验证 `sys_users`、`sys_sessions`、`sys_password_reset_tokens` 约束、级联外键以及五级 **Data Scope** 查询在重命名后行为完全一致。
- **纯加密不变量单元接缝（轻量、毫秒级）**：
  - 针对 `sessions` 模块的纯密码与令牌派生边界，验证 Argon2id PHC 字符串格式与参数校验、常时间比对、并发信号量上限 `4` 生效，以及 `HMAC-SHA256` 域分离（`"session"` 与 `"password-reset"` 不可跨用途匹配、`AUTH_SECRET` 变更立即失效旧哈希）。
- **跨包契约、静态守卫与端到端浏览器回归接缝**：
  - `pnpm openapi:check` 与 `pnpm check` 验证 OpenAPI 契约、Node 24 类型检查、Lint 与格式零问题。
  - 全仓架构边界测试验证所有工作区彻底无 `better-auth` / `@better-auth/core`，以及 `apps/web` 文档站静态构建通过。
  - 既有 Playwright E2E 核心套件验证真实浏览器下的登录/登出、个人中心改密、Mailpit 找回密码、**Impersonation** 发起与退出恢复及缓存监控页面回归。
- **参考先例（Prior Art）**：
  - 认证、会话治理、**Impersonation**、个人中心与密码找回沿用 `apps/api` 既有基于 `ApiTestHarness` 的集成测试套件模式。
  - 内置定时清理处理器沿用 `apps/api` 既有日志留存清理与导出清理集成测试模式。
  - 迁移与五级 **Data Scope** 沿用 `packages/db` 既有 Testcontainers 数据库测试模式。
  - 静态边界扫描与浏览器全链路回归沿用 `apps/admin`、`apps/web` 与 Playwright 既有守卫和 E2E 套件。

## Out of Scope

- **存量 Better Auth `scrypt` 密码无缝兼容与 rehash-on-login**：已确认当前无须保留存量生产 `scrypt` 密码数据，本次仅实现纯 Argon2id，不引入双算法兼容代码。
- **外部 OAuth 2.0 / OIDC 企业 SSO 登录（如飞书、钉钉、GitHub、Okta）或 OAuth 2.0 Authorization Server**：不在本次范围内；未来需要外部身份源登录时，可在当前原生 **Session** 层之上新增 `sys_user_identities` 绑定表与显式白名单回调端点。
- **多因素认证（TOTP / WebAuthn / Passkey）与短期临时封禁到期（`ban_expires`）**：不在本次范围内；本次已刻意移除未使用的 `ban_expires` 列。
- **全站多语言 i18n 文案迁移（ADR-0008）与多租户 SaaS 隔离（ADR-0006 Spec 10）**：各自独立推进，本次仅确保表名与认证架构与最新 ADR 保持一致。

## Further Notes

- 本次重构彻底消除了 ADR-0003 遗留的 Better Auth 黑盒摩擦，使 `apps/api/src/modules/sessions` 成为完全透明、单事务、零外部认证框架依赖的认证与会话治理模块，同时保留与既有 OpenAPI 认证端点和前端 `@workspace/api-client` 的平滑衔接。
- 实施拆单时建议按垂直切片推进：先升级 Node 24 基线与完成 `packages/db` `0017` Schema/迁移；随后落地原生密码/令牌与 PostgreSQL **Session** 引擎并切换 `ApiTestHarness` 与核心认证/治理链路；接着补齐管理员重置密码撤销、定时清理任务、缓存监控与环境收口；最后清理 `better-auth` 依赖、更新文档站与架构守卫并跑通全仓门禁及 E2E。
