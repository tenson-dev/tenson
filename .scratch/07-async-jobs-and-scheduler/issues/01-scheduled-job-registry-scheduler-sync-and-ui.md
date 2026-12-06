# 01: 定时任务数据模型、白名单处理器注册表、BullMQ 调度同步与任务管理页

**What to build:** 端到端交付 **Scheduled Job** 定义与动态调度同步闭环：在 `@workspace/shared` 扩展任务调度 **Permission** 目录与状态/触发类型常量；在 `@workspace/db` 建立 `sys_jobs` 持久化表与迁移；在 `apps/api` 基于现有 Redis 封装可复用的 BullMQ 队列基础设施（供后续 Spec 08 **Export Job** 复用）并登记只读 `bull:` Redis 命名空间，建立零反射白名单处理器注册表（内置系统健康巡检与 Spec 08 约定的 `cleanup-expired-exports` 占位处理器），实现启动幂等对账与写操作提交后（post-commit）实时同步 BullMQ Job Scheduler；同步 OpenAPI 契约并在 `apps/admin` 交付 `/monitor/jobs` 定时任务管理页，支持 CRUD、白名单处理器选择、Cron 表达式预设与触发预览、JSON 参数校验及一键启停。

**Blocked by:** Spec 05 (resolved), Spec 06 (resolved)

**Status:** ready-for-agent

- [ ] 在 `@workspace/shared` 扩展「系统监控」分组下的 **Permission** 目录（`monitor:job:list` 及子动作 `monitor:job:create`、`monitor:job:update`、`monitor:job:delete`、`monitor:job:run`，以及 `monitor:job-log:list`）并确保幂等种子可同步写入；定义 **Scheduled Job** 调度状态（`enabled` / `paused`）与触发方式（`SCHEDULED` / `MANUAL`）等共享常量（执行日志状态复用既有 `sys_job_status` **Dictionary**）
- [ ] 在 `@workspace/db` 新增 `sys_jobs` Drizzle 表（`id BIGINT IDENTITY`、`name`、`job_group`、`handler_key TEXT NOT NULL`、`cron_expression TEXT NOT NULL`、`payload JSONB`、`status`、`retry_attempts INT DEFAULT 3`、`timeout_ms INT`、`remark`、`created_by TEXT REFERENCES "user"(id)`、`created_at`、`updated_at`）并生成可重复执行的 SQL 迁移；遵循 `pnpm-workspace.yaml` 的 `catalog:` 依赖卫生规范
- [ ] 在 `apps/api` 引入 `bullmq` 并封装共享队列工厂、队列注册表与独立连接配置（Worker 兼容 `maxRetriesPerRequest: null`，可直接被 Spec 08 **Export Job** 队列与看板复用）；在规范 Redis 命名空间注册表中登记 `bull:` 前缀并标记为只读受保护命名空间，禁止经由缓存监控接口执行单键或整前缀 `UNLINK` 清理，避免破坏活跃调度元数据
- [ ] 在 `apps/api` 建立严格的白名单处理器注册表（禁止任意 shell 命令、字符串反射或动态导入）：每项处理器显式声明 `handlerKey`、中文名称/描述、参数 Zod v4 Schema、默认参数示例与异步执行函数；内置系统健康巡检示例处理器与面向 Spec 08 的 `cleanup-expired-exports` 占位处理器
- [ ] 在 `apps/api` 新增定时任务 OpenAPI 模块，提供 `GET /api/monitor/jobs/handlers`、`GET /api/monitor/jobs`（分页与关键字/分组/状态/处理器筛选，`ILIKE` 统一安全转义，返回 `nextRunAt` 下次触发时间）、`POST /api/monitor/jobs`、`PATCH /api/monitor/jobs/{id}`、`PATCH /api/monitor/jobs/{id}/status`（启用/暂停）与 `DELETE /api/monitor/jobs/{id}`；所有端点经 `runtime.protect()` 声明 **Permission**、限流等级与 **Audit Log**（写操作记录 `onAuditDiff` 变更差异）；校验 Cron 表达式合法性与 `payload` 符合对应处理器 Zod v4 Schema，未注册 `handler_key` 或非法入参统一返回 `400`
- [ ] 实现 BullMQ Job Scheduler 同步机制：服务启动时执行一次幂等对账（将启用任务 `upsertJobScheduler`，清理 Redis 中已暂停或已删除的孤儿调度器）；所有增/改/启停/删操作均在数据库事务提交后（post-commit）同步更新或移除对应调度器
- [ ] 执行 `pnpm openapi:sync` 并在 `apps/admin` 注册 `/monitor/jobs` 路由与「系统监控 -> 定时任务」侧边栏菜单（受 `monitor:job:list` 守卫）；严格复用 `@workspace/ui` 原语（零原生表单/表格标签）与共享抽象（`defineTableSearch`、`DataTable`、`createActionsColumn`/`DataTableRowActions`、`QueryErrorAlert`、`useApiAction`、`ConfirmDialog`、`<Can>`、`Select` 可变 `items`）构建管理页，支持新增/编辑弹窗（白名单处理器下拉、常用 Cron 表达式预设与合法性/下次触发预览、JSON 参数输入、重试次数与超时配置）及一键启用/暂停切换
- [ ] 编写单元测试（白名单注册表、Cron 校验与下次触发时间计算、参数 Schema 校验、只读 Redis 命名空间删除拦截）与后端集成测试（Testcontainers PG 17 + Redis 7）：验证创建/更新/暂停/恢复/删除后数据库与 BullMQ Job Scheduler 实时一致、启动幂等对账清理孤儿调度器、非法 Cron 或未注册 `handler_key` 返回 `400`、无 **Permission** 返回 `403` 及 **Audit Log** 留痕，并确保 `pnpm check`、`pnpm openapi:check` 与受影响工作区测试全绿
