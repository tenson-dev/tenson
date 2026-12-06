# 01: 定时任务数据模型、白名单处理器注册表、BullMQ 调度同步与任务管理页

**What to build:** 运维管理员可在「系统监控 -> 定时任务」页面查看全部 **Scheduled Job**（含名称、分组、白名单处理器、Cron 表达式、参数载荷、启用/暂停状态与下次触发时间），从受信任的白名单处理器清单中选择并新增或编辑 **Scheduled Job**（实时校验 Cron 表达式与 JSON 参数 Schema，拒绝未注册处理器与任意动态执行），以及一键启用、暂停或删除；所有变更在保存后无需重启服务即可实时同步至 Redis 中的 BullMQ 调度器（服务启动时也会自动幂等对账），并完整写入 **Audit Log**；同时沉淀可复用的 BullMQ 队列基础设施供后续 Spec 08 **Export Job** 直接接入。

**Blocked by:** None (can start immediately; prerequisite Spec 05 and Spec 06 are resolved)

**Status:** resolved

- [x] 在 `@workspace/shared` 扩展「系统监控」分组下的 **Permission** 目录（`monitor:job:list` 及子动作 `monitor:job:create`、`monitor:job:update`、`monitor:job:delete`、`monitor:job:run`，以及 `monitor:job-log:list`）并确保幂等种子可同步写入；定义 **Scheduled Job** 调度状态（`enabled` / `paused`）与触发方式（`SCHEDULED` / `MANUAL`）等共享常量（执行日志状态复用既有 `sys_job_status` **Dictionary**）
- [x] 在 `@workspace/db` 新增 `sys_jobs` Drizzle 表（`id BIGINT IDENTITY`、`name`、`job_group`、`handler_key TEXT NOT NULL`、`cron_expression TEXT NOT NULL`、`payload JSONB`、`status`、`retry_attempts INT DEFAULT 3`、`timeout_ms INT`、`remark`、`created_by TEXT REFERENCES "user"(id)`、`created_at`、`updated_at`）并生成可重复执行的 SQL 迁移；遵循工作区 `catalog:` 依赖版本约定
- [x] 在 `apps/api` 引入 `bullmq` 并封装共享队列工厂、队列注册表与独立连接配置（Worker 兼容 `maxRetriesPerRequest: null`，可直接被 Spec 08 **Export Job** 队列与看板复用）；在规范 Redis 命名空间注册表中登记 `bull:` 前缀并标记为只读受保护命名空间，禁止经由缓存监控接口执行单键或整前缀 `UNLINK` 清理，避免破坏活跃调度元数据
- [x] 在 `apps/api` 建立严格的白名单处理器注册表（禁止任意 shell 命令、字符串反射或动态导入）：每项处理器显式声明 `handlerKey`、中文名称/描述、参数 Zod v4 Schema、默认参数示例与异步执行函数；内置系统健康巡检示例处理器与面向 Spec 08 的 `cleanup-expired-exports` 占位处理器
- [x] 在 `apps/api` 新增定时任务 OpenAPI 模块，提供 `GET /api/monitor/jobs/handlers`、`GET /api/monitor/jobs`（分页与关键字/分组/状态/处理器筛选，`ILIKE` 统一安全转义，返回 `nextRunAt` 下次触发时间）、`POST /api/monitor/jobs`、`PATCH /api/monitor/jobs/{id}`、`PATCH /api/monitor/jobs/{id}/status`（启用/暂停）与 `DELETE /api/monitor/jobs/{id}`；所有端点经 `runtime.protect()` 声明 **Permission**、限流等级与 **Audit Log**（写操作记录 `onAuditDiff` 变更差异）；校验 Cron 表达式合法性与 `payload` 符合对应处理器 Zod v4 Schema，未注册 `handler_key` 或非法入参统一返回 `400`
- [x] 实现 BullMQ Job Scheduler 同步机制：服务启动时执行一次幂等对账（将启用任务 `upsertJobScheduler`，清理 Redis 中已暂停或已删除的孤儿调度器）；所有增/改/启停/删操作均在数据库事务提交后（post-commit）同步更新或移除对应调度器
- [x] 执行 `pnpm openapi:sync` 并在 `apps/admin` 注册 `/monitor/jobs` 路由与「系统监控 -> 定时任务」侧边栏菜单（受 `monitor:job:list` 守卫）；严格复用 `@workspace/ui` 原语（零原生表单/表格标签）与共享抽象（`defineTableSearch`、`DataTable`、`createActionsColumn`/`DataTableRowActions`、`QueryErrorAlert`、`useApiAction`、`ConfirmDialog`、`<Can>`、`Select` 可变 `items`）构建管理页，支持新增/编辑弹窗（白名单处理器下拉、常用 Cron 表达式预设与合法性/下次触发预览、JSON 参数输入、重试次数与超时配置）及一键启用/暂停切换
- [x] 编写单元测试（白名单注册表、Cron 校验与下次触发时间计算、参数 Schema 校验、只读 Redis 命名空间删除拦截）与后端集成测试（Testcontainers PG 17 + Redis 7）：验证创建/更新/暂停/恢复/删除后数据库与 BullMQ Job Scheduler 实时一致、启动幂等对账清理孤儿调度器、非法 Cron 或未注册 `handler_key` 返回 `400`、无 **Permission** 返回 `403` 及 **Audit Log** 留痕；同步文档站（`apps/web`）中定时任务调度与白名单处理器章节，并确保 `pnpm check`、`pnpm openapi:check`、`pnpm --filter web build` 与受影响工作区测试全绿

**Resolution note:** 已落地 `@workspace/shared` 任务权限与共享常量、`@workspace/db` `sys_jobs` 表与 `0009_add_sys_jobs.sql` 迁移、`apps/api` `createJobsModule`（`createBullMQQueue` 通用工厂、只读 `bull:` 命名空间、零反射白名单注册表、`FOR UPDATE` + 按任务 ID 串行化 post-commit 调度同步与无 TOCTOU 竞态启动对账）、OpenAPI 同步、`apps/admin` `/monitor/jobs` 页面（含参数载荷列、分组筛选与防抖 Cron 预览）及 `apps/web` 文档；双轴 Code Review 发现项已全部修复并通过单元/Testcontainers 集成测试与全仓静态门禁。
