# 02: 日志留存自动清理定时任务（`cleanup-expired-logs`）、防误删护栏与文档同步

**What to build:** 运维管理员开箱即拥有默认启用的每日内置 **Scheduled Job**（`cleanup-expired-logs`，每日 `04:00 UTC` 与导出清理错峰），可在现有「定时任务」与「任务日志」页面执行 `dryRun: true` 只读计数预览、参数临时覆盖及真实分批短语句清理——精准删除超过留存期的 **Audit Log**、**Login Log** 与终态（`success` / `failed`）**Job Log**，保护未过期行与执行中（`running` / `pending`，含清理任务自身）记录，支持 `0` 永久保留、单轮单表防饥饿上限截断、`AbortSignal` 超时优雅中止，以及数据库非法配置值 fail-safe 跳过与分表错误隔离失败告警；同步完善文档站说明并完成全仓发布门禁验证。

**Blocked by:** 01: 日志留存内置 System Config、写时校验与严格整数读取器

**Status:** ready-for-agent

- [ ] 在 `@workspace/db` 核心初始化播种逻辑中幂等写入默认启用的每日内置 **Scheduled Job**（`jobGroup: "system"`、`handlerKey: "cleanup-expired-logs"`、`cronExpression: "0 4 * * *"`、`payload: { dryRun: false }`、`retryAttempts: 3`、`timeoutMs: 300_000`），重跑播种不重复插入且保留既有运维修改；零数据库 Schema 变更与迁移
- [ ] 在 `logs` 模块实现日志留存清理引擎（`executeExpiredLogsCleanup`），严格限定覆盖 **Audit Log**、**Login Log** 与 **Job Log** 三张表：
  - 按 `payload` 显式覆盖 > **System Config** 有效值 > 配置行缺失默认回退（`180 / 90 / 30`）解析各表留存天数；解析值为 `0` 时标记永久保留并跳过该表
  - 按 UTC 滑动窗口截止时间（`now - retentionDays * 86_400_000`）筛选过期行；清理 **Job Log** 时强制限定终态（`status IN ('success', 'failed')`），直接命中现有 `(status, started_at)` 索引并保护 `running` / `pending` 记录（含清理任务自身当次运行）
  - 支持 `dryRun: true` 只读计数预览与 `dryRun: false` 独立短语句循环分批删除（默认 `batchSize = 5,000`、单轮单表上限 `maxDeletePerTable = 100,000` 并标注截断）；每批开始前检查 `AbortSignal`，超时即优雅中止并保留已提交批次成果
  - 落地 fail-safe 与分表错误隔离：数据库配置行存在但值非法或越界时跳过该表不删行，单表执行异常不阻断其余表清理，三表处理完毕后汇总结果与错误并抛错使本次 **Job Log** 记为 `failed` 触发既有最终失败告警
- [ ] 在 `jobs` 模块白名单处理器注册表中注册 `cleanup-expired-logs` 及其严格 Zod v4 `payload` Schema（支持 `dryRun`、三项可选 `0..3650` 留存天数覆盖、`batchSize` `100..20000`、`maxDeletePerTable` `1000..1000000`，拒绝未知字段），透传 `db`、`configReader` 与 `signal`，将结构化中文清理摘要写入 **Job Log** 的 `result_summary` 且不向 `sys_audit_logs` 伪造后台审计记录
- [ ] 在既有白名单注册表测试套件中补充 `cleanup-expired-logs` 注册与载荷边界校验，并新增基于 `ApiTestHarness`（真实 PostgreSQL 17 + Redis 7 + BullMQ Worker）的端到端集成测试，覆盖幂等播种、`dryRun` 零副作用、真实清理与终态保护、`0` 永久保留、`payload` 覆盖与缺失回退、分批删除与上限截断续跑、`AbortSignal` 超时中止、非法配置 fail-safe 跳过且其余表照常清理并触发最终失败告警
- [ ] 同步更新 `apps/web` 文档站（定时任务内置处理器章节与审计日志留存治理章节），并通过全仓门禁：`pnpm check`、`pnpm openapi:check`、`pnpm --filter web build` 及受影响工作区全部单元测试与集成测试全绿
