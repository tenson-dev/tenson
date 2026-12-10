# 03: 落地 `0017` 瘦身 Schema 与原生 PostgreSQL Cookie Session 认证及治理核心（卸载 Better Auth）

**What to build:** 彻底移除 `better-auth` 与 `@better-auth/core`，通过增量数据库迁移 `0017` 将认证数据模型瘦身为 `sys_users`、`sys_sessions`、`sys_password_reset_tokens` 三张强约束表，并以 `apps/api` 原生 PostgreSQL Cookie **Session** 引擎完整接管登录/登出、单次索引鉴权、单 Cookie **Impersonation**、单事务 **User** 治理、批量导入、个人中心改密、管理员重置密码撤销与密码找回全链路，对外保持既有 OpenAPI 认证端点路径与前端体验无缝衔接。

**Blocked by:** 01: 升级运行基线至 Node 24 LTS 并实现原生 Argon2id / 令牌 / Cookie 安全原语, 02: 环境变量收敛为 `AUTH_SECRET`（移除 `BETTER_AUTH_URL`）与敏感脱敏同步

**Status:** ready-for-agent

- [ ] 在 `packages/db` 生成并验证可重复执行的 `0017` 增量迁移：将 `"user"` 重命名为 `sys_users`（删除 `email_verified`、`image`、`display_username`、`role`、`ban_expires`，收紧 `username` 非空，新增 `password_hash NOT NULL`）、将 `session` 重命名为 `sys_sessions`（清空旧 Better Auth 会话，将 `token` 改为唯一 `token_hash`，补齐 `impersonated_by -> sys_users(id) ON DELETE CASCADE`、`impersonator_session_id -> sys_sessions(id) ON DELETE CASCADE` 及 `expires_at` 索引）、以 `sys_password_reset_tokens`（`user_id -> sys_users(id) ON DELETE CASCADE`、`token_hash` 唯一、`expires_at` 索引）替代并删除 `verification`、删除 `account`；Schema 导出 `sysUsers`、`sysSessions`、`sysPasswordResetTokens` 并暂留 `user`/`session` 导出别名隔离非认证模块改名波及面
- [ ] 验证本地旧库升级保留 **User**、角色绑定与业务关联，使旧密码失效，邮箱找回或管理员重置后可用新密码登录。
- [ ] `POST /api/auth/sign-in` 与 `POST /api/auth/sign-out` 切换至原生 PostgreSQL 引擎：登录支持规范化用户名查询、未知用户执行占位 Argon2id 校验、单事务原子写入 `sys_sessions` 与成功 **Login Log**（落库失败自动回滚不发 Cookie）并签发单枚 `sid` / `__Host-sid` Cookie；登出按 `token_hash` 立即删除会话并幂等清理 Cookie（数据库异常时返回 `503`）
- [ ] 鉴权中间件与 `readSession` 切换为单次 PostgreSQL 索引联合查询（同步读取 **Session**、目标 **User** 及 `impersonated_by` 对应操作员 `banned` 状态，彻底不读写 Redis `ba:` 键）：普通 **Session** 实现 7 天滑动续期（距上次刷新 ≥ 24 小时才写库并重发 Cookie）与 `created_at + 30 天` 绝对上限；**Impersonation** **Session** 固定 1 小时且严禁续期
- [ ] **Impersonation** 切换为单 Cookie + `impersonator_session_id` 外键级联机制并移除 `allowImpersonationEscape` / `allowBannedWhenImpersonating` 特例分支：发起模拟不写 **Login Log** 且签发单枚模拟 Cookie；退出模拟在单事务内锁定模拟会话与原会话并校验原会话有效且操作员未停用，轮转原会话 `token_hash`（保持原 `session.id` 连续以维持 SSE 与 **Audit Log** 一致性）、删除模拟会话并下发新 Cookie，原会话缺失或失效时返回 `400`；目标 **User** 被停用、操作员被停用或操作员原会话被强退时，相关模拟会话均立即彻底删除（返回 `401` 并推送 SSE），目标停用时受影响操作员重新登录自身账号即可
- [ ] 全面重构 **User** 与 **Session** 治理并移除所有无用的 `headers` 透传：单事务创建 **User**（含 `password_hash`、加密手机号与初始 **Role** 绑定，消除手动补偿删除）、`seed` 直建初始 **Super Admin**、Excel 批量导入将 `PASSWORD_HASH_CONCURRENCY` 降至 `4` 并直写 `sys_users`、停用/删除/强退单条或全部 **Session** 在数据库层原子生效并广播 SSE（利用外键级联消除 Redis 键清理与删库兜底）
- [ ] 补齐全部密码变更安全闭环：个人中心 `changeOwnPassword` 在普通 Drizzle 事务内锁定 `sys_users` 与当前 `sys_sessions` 行（保活当前 `session.id`）并按需撤销其他会话；管理员 `setUserPassword`（`POST /api/users/{id}/reset-password`）在同一事务内更新 `password_hash` 并撤销目标 **User** 全部活跃 **Session**（含其发起的模拟会话）且广播 SSE；找回密码 `requestPasswordReset` 先删除该 **User** 旧未消费令牌再签发 30 分钟新令牌，`resetPassword` 通过原子 `DELETE ... RETURNING` 单次消费并复核目标 `!banned` 后更新密码并撤销全部活跃 **Session**
- [ ] 从 `apps/api` 卸载 `better-auth` 与 `@better-auth/core`，删除 Better Auth 引擎、事务补丁、Lua 墓碑脚本及 `APIError` 映射分支；切换 `ApiTestHarness` 为原生夹具，确保 `packages/db` 迁移/Data Scope 测试与 `apps/api` 全部认证、鉴权、会话治理、**Impersonation**、个人中心、密码找回、用户管理与导入集成测试以及 `pnpm check` 全绿
