# 03: 大数据量异步 Export Job、BullMQ Worker、SSE 推送与「我的导出记录」中心

**What to build:** 当后台 **User** 导出的匹配数据超过 5,000 行（例如 20,000 行）时，系统自动将其转为后台异步 **Export Job** 并即时提示已进入后台处理；独立 BullMQ Worker 在执行前按发起人最新的 **Authorization Snapshot** 二次校验权限与 **Data Scope**，通过游标分批查库流式生成 `.xlsx` 并上传至私有对象存储，完成后经 SSE 在 2 秒内向目标 **User** 推送完成提醒与一键受控下载入口。**User** 还可在「我的导出记录」抽屉中查看自己发起的 **Export Job** 状态、行数与过期倒计时并随时受控下载，且严格隔离他人记录。

**Blocked by:** 01: 对象存储基础设施、预签名直传与受控下载闭环, 02: 流式 Excel 引擎与用户管理同步导出（≤ 5,000 行）

**Status:** resolved

- [x] 在 `@workspace/shared` 定义 **Export Job** 状态常量（排队中 `pending` / 生成中 `processing` / 已完成 `completed` / 失败 `failed` / 已过期 `expired`）并核对现有 `export.completed` SSE 事件载荷契约；在 `@workspace/db` 新增 `sys_export_jobs` Drizzle 表（`id BIGINT IDENTITY`、`biz_type`、`file_name`、`query_params JSONB`、`status`、`total_rows INT`、`file_id BIGINT REFERENCES sys_files(id)`、`error_message TEXT`、`created_by TEXT NOT NULL REFERENCES "user"(id)`、`expires_at TIMESTAMPTZ`、`created_at TIMESTAMPTZ`、`finished_at TIMESTAMPTZ`）及索引，生成可重复执行的 SQL 迁移
- [x] 在 `apps/api` 基于 Spec 07 共享队列工厂注册 `export-jobs` BullMQ 队列并接入 `QueueRegistry`（使 **Super Admin** 队列看板自动展示异步导出队列）；扩展独立 Worker 的环境配置与启动引导，支持对象存储与字段加解密密钥环，使其可独立运行异步导出消费者
- [x] 完善 **User** 导出分流：匹配行数 `> 5,000`（阈值支持测试注入覆盖）时写入 `pending` 状态 `sys_export_jobs`、投递 BullMQ 任务并返回 `202 Accepted`（含任务元信息）与 **Audit Log**；Worker 消费时：
  - 执行前强制按 `created_by` 加载最新 **Authorization Snapshot** 与账号状态，若 **User** 已停用/删除或 `system:user:export` **Permission** 已被撤销，立即将任务置为 `failed` 并终止导出，杜绝权限回收后的越权数据泄漏
  - 校验通过后按最新 **Data Scope** 与筛选参数游标分批查库，通过 ExcelJS `WorkbookWriter` 流式上传至私有桶并登记 `sys_files`（过期时间读取 **System Config** 保留天数，兜底 7 天），更新 `sys_export_jobs` 为 `completed`（含 `total_rows`、`file_id`、`finished_at`、`expires_at`），并经 Spec 06 `eventHub.publishToUser` 推送 `export.completed` SSE 事件（下载入口指向后端受控下载端点，避免通过 Pub/Sub 暴露原始预签名链接）
- [x] 在 `apps/api` 提供「我的导出记录」接口（列表查询遵循 ADR-0002 走 OpenAPI 并执行 `pnpm openapi:sync`，强制仅过滤 `created_by = currentUser.id`；受控下载端点校验本人归属、任务 `completed` 且未过期后签发短期预签名 GET URL 或受控跳转），跨 **User** 访问统一拒绝
- [x] 在 `apps/admin` 完善导出端到端体验：
  - 更新「用户管理」导出交互，兼容 `200` 同步下载与 `202` 异步受理提示
  - 在顶部栏通知铃铛旁新增「我的导出记录」抽屉（严格复用 `@workspace/ui` 原语，展示状态徽章、行数、过期倒计时、失败原因与一键受控下载按钮），并联动 `RealtimeProvider` 的 `onExportCompleted` 自动刷新导出记录缓存与弹窗一键下载
- [x] 编写后端集成测试（Testcontainers PostgreSQL 17 + Redis 7 + RustFS + BullMQ Worker）：验证 20,000 行大数据集自动转异步 **Export Job**、Worker 执行期间内存占用平稳、2 秒内收到目标 **User** 的 SSE 完成通知、受控下载后的 `.xlsx` 行数与脱敏/翻译内容完整准确；验证排队期间撤销权限或停用账号时 Worker 拒绝导出并标为 `failed`；验证其他 **User** 无法查看或下载他人导出记录；确保 `pnpm check`、`pnpm openapi:check` 与受影响工作区测试通过

**Resolution:** Implemented `sys_export_jobs` schema & migration (`0012_add_sys_export_jobs.sql`), `export-jobs` BullMQ queue/Worker with fresh `Authorization Snapshot` re-validation and keyset-cursor streaming to private S3, `/api/exports` OpenAPI routes + `/api/exports/:id/download` controlled redirect, Admin "我的导出记录" header drawer + `RealtimeProvider` cache invalidation, and verified 20,000-row async export + revocation/ban/owner-isolation integration tests against PostgreSQL 17 + Redis 7 + RustFS.
