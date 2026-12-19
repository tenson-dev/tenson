# 05: 过期导出清理定时任务（`cleanup-expired-exports`）、保留期 System Config 与文档同步

**What to build:** 运维管理员开箱即可获得一个默认启用的每日内置 **Scheduled Job**（`cleanup-expired-exports`），自动按 **System Config** 配置的保留天数（默认 7 天）扫描并删除对象存储中已过期的异步 **Export Job** 产物、短期导入错误报告以及超期未确认的 `pending` 上传文件，并将数据库状态更新为 `expired` / `cleaned`，在任务执行日志中清晰输出清理摘要，防止对象存储空间无限膨胀。同时将 Spec 08 对象存储与流式 Excel 导入导出架构完整同步至文档站并完成全仓回归验证。

**Blocked by:** 03: 大数据量异步 Export Job、BullMQ Worker、SSE 推送与「我的导出记录」中心, 04: 用户管理 Excel 模板下载与流式批量导入（Zod 校验与错误报告）

**Status:** resolved

- [x] 在 `@tenson/db` 幂等种子中新增内置受保护 **System Config**（如 `export.retention_days`，默认 `"7"`，`isBuiltin: true`，允许管理员在线调节过期保留天数）与默认启用的每日 **Scheduled Job**（绑定 `cleanup-expired-exports`，例如每日凌晨 03:00 运行，避免重复插入）
- [x] 在 `apps/api` 将 Spec 07 预留的 `cleanup-expired-exports` 占位处理器替换为真实实现，并确保 API 内嵌与独立 Worker 均注入对象存储服务依赖：
  - 读取 **System Config** 中的保留天数（与处理器参数、兜底 7 天清晰确定优先级），扫描已过期的 `sys_export_jobs` 关联文件、已过期的短期 `sys_files`（如导入错误报告）以及超期残留的 `pending` 上传记录
  - 批量安全删除 S3 / RustFS 对象（容忍对象已被提前删除的幂等情况），在数据库中将对应 `sys_export_jobs.status` 更新为 `expired`、将 `sys_files.status` 更新为 `cleaned`；支持 `dryRun: true` 仅统计待清理数量而不修改数据库或删除对象
  - 返回包含扫描数、实际删除对象数、更新记录数与 `dryRun` 标记的结构化执行摘要，在「系统监控 -> 任务日志」清晰展示
- [x] 编写后端集成测试（Testcontainers PostgreSQL 17 + Redis 7 + RustFS）：验证手动触发 `cleanup-expired-exports` 后过期 S3 对象被真实删除、未过期文件不受影响、`sys_export_jobs` 状态转为 `expired` 且 `sys_files` 状态转为 `cleaned`、`dryRun: true` 零副作用，以及修改 **System Config** 保留天数后清理范围与新导出过期时间均同步生效
- [x] 更新 `apps/web` 文档站，补充 Spec 08 对象存储（私有桶 + 预签名直传与受控下载安全模型、RustFS 与生产 S3/OSS/R2 切换）及流式 Excel 导入导出（声明式映射、**Dictionary** 双向翻译、5,000 行同步/异步分流、**Export Job** 权限二次校验与定时清理）文档章节
- [x] 执行完整回归验证门禁：`pnpm check`、`pnpm openapi:check`、`pnpm --filter @tenson/web build` 及受影响工作区全部单元测试与集成测试全绿，确认无契约漂移与未跟踪文件残留

**Resolution:** Aligned `EXPORT_RETENTION_CONFIG_KEY` to built-in `sys.export.retentionDays`, idempotently seeded the daily enabled `cleanup-expired-exports` Scheduled Job (`0 3 * * *`) in `packages/db/src/seed.ts`, implemented `executeExpiredExportsCleanup` with `dryRun` and retention-priority resolution (`payload` -> `sys.export.retentionDays` -> `7`), injected `objectStorage` into `JobsModule`/Worker, verified full end-to-end cleanup + live config sync in `apps/api/src/exports-cleanup.integration.test.ts`, and documented Spec 08 in `apps/web/content/docs/storage-and-excel-io.mdx` with clean prerender build.
