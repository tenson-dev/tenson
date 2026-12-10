# 06: 新增内置定时清理任务 `cleanup-expired-auth-records` 与默认种子调度

**What to build:** 为纯 PostgreSQL 权威存储的 `sys_sessions` 与 `sys_password_reset_tokens` 建立自动化过期清理机制，通过平台既有的内置 **Scheduled Job** 体系每日分批安全清除已过期的认证记录并在 **Job Log** 中留痕，避免长期运行导致表数据积压。

**Blocked by:** 03: 落地 `0017` 瘦身 Schema 与原生 PostgreSQL Cookie Session 认证及治理核心（卸载 Better Auth）

**Status:** ready-for-agent

- [ ] 在 `apps/api` 内置 **Scheduled Job** 处理器注册表注册 `cleanup-expired-auth-records`（采用严格 Zod 参数校验，支持可选 `batchSize` 默认 `1000`、`maxDeletePerTable` 与 `dryRun` 默认 `false`）
- [ ] 清理执行器按 `expires_at <= now()` 分批删除已过期的 `sys_sessions` 与 `sys_password_reset_tokens`，完整响应 `AbortSignal` 取消信号并登记超时进度摘要回调，绝不删除任何未过期活跃记录；`dryRun: true` 仅统计待清理数量且不执行删除
- [ ] 在系统初始化 `seed` 中幂等注册默认的每日凌晨（UTC）系统定时任务，确保重复执行 `seed` 不会产生重复任务或覆盖管理员后续调整的计划
- [ ] 通过 `JobHandlerRegistry` 与真实 PostgreSQL 集成测试覆盖 `dryRun`、分批删除上限、活跃记录零误删、**Job Log** 摘要输出与 `seed` 幂等注册，并保持 `pnpm check` 全绿
