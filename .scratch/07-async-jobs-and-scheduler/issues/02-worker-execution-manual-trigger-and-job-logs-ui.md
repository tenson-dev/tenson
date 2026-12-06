# 02: 统一 Worker 执行管线、立即执行一次与任务执行日志查询页

**What to build:** 运维管理员既可让已启用的 **Scheduled Job** 在多副本集群内按 Cron 表达式准点且仅执行一次，也可在「定时任务」页面点击「立即执行一次」手工补跑；每次执行（定时或手动）均按白名单处理器安全派发、受单任务超时与重试次数约束，并自动记录开始/结束时间、耗时、执行状态、输出摘要与脱敏后的完整错误堆栈；运维人员可一键从任务行跳转或在「系统监控 -> 任务日志」页面按任务、状态、触发方式与时间区间筛选检索，并在详情抽屉查看完整错误堆栈。后台 BullMQ Worker 与 HTTP 路由保持解耦，支持未来独立进程运行并暴露 `close()` 排空方法供 Spec 09 优雅停机编排复用。

**Blocked by:** 01: 定时任务数据模型、白名单处理器注册表、BullMQ 调度同步与任务管理页

**Status:** resolved

- [x] 在 `@workspace/db` 新增 `sys_job_logs` Drizzle 表（`id BIGINT IDENTITY`、`job_id BIGINT REFERENCES sys_jobs(id) ON DELETE CASCADE`、`handler_key`、`trigger_type`、`status` 对齐既有 `sys_job_status` **Dictionary** 的 `running` / `success` / `failed`、`duration_ms INT`、`result_summary TEXT`、`error_stack TEXT`、`started_at TIMESTAMPTZ`、`finished_at TIMESTAMPTZ`），为 `(job_id, started_at)` 建立查询索引并生成可重复执行的 SQL 迁移
- [x] 在 `apps/api` 实现与 HTTP 路由解耦的统一 BullMQ Worker 执行管线与可独立启动的 Worker 入口封装（支持未来拆分为独立进程而无需修改业务处理器代码），暴露幂等的 `close()` 排空方法并接入服务退出流程（为 Spec 09 全套优雅停机预留接缝）
- [x] Worker 消费逻辑统一承接 `SCHEDULED` 与 `MANUAL` 作业：仅从白名单注册表查找处理器（未知标识直接不可重试失败，杜绝动态执行）；按任务配置强制执行 `timeout_ms` 超时中止（`AbortController` / 超时保护）与 `retry_attempts` 退避重试；开始时写入 `running` 日志，结束时回填 `status`、`finished_at`、`duration_ms`、`result_summary` 与经敏感信息脱敏的 `error_stack`；暴露清晰的最终失败回调钩子（仅在重试次数全部耗尽时触发），供后续告警适配器挂载
- [x] 新增手动立即触发接口 `POST /api/monitor/jobs/{id}/run`（声明 `monitor:job:run`、`rateTier: "sensitive"` 及 **Audit Log** 留痕）：向同一 BullMQ 队列追加一次性即时 Job（标记 `triggerType = "MANUAL"`），共用统一 Worker 与日志落盘管线
- [x] 新增执行日志只读 OpenAPI 接口 `GET /api/monitor/job-logs` 与 `GET /api/monitor/job-logs/{id}`（声明 `monitor:job-log:list`）：支持按 `jobId`、`handlerKey`、`triggerType`、`status`、起止时间区间及关键字（`ILIKE` 安全转义）分页筛选并按 `started_at DESC` 排序，详情接口返回完整 `result_summary` 与 `error_stack`
- [x] 执行 `pnpm openapi:sync`；在 `/monitor/jobs` 行操作中接入「立即执行一次」（受 `monitor:job:run` 权限控制，带确认/反馈提示）与「查看日志」（携带 `?jobId=` 跳转 `/monitor/job-logs`，受 `monitor:job-log:list` 控制）；注册 `/monitor/job-logs` 路由与「系统监控 -> 任务日志」侧边栏菜单，构建任务日志页面（全部采用 `@workspace/ui` 原语：任务筛选、绑定 `sys_job_status` 的 `DictSelect` / `DictTag`、触发方式筛选、`<DatePicker mode="range" months={2} clearable />` 日期范围筛选，以及展示完整输出摘要与可复制错误堆栈的详情抽屉）
- [x] 编写后端集成测试（Testcontainers PG 17 + Redis 7 与真实 BullMQ Worker，不 Mock 核心队列流转）：分别触发成功处理器与故意抛错处理器的「立即执行一次」，验证 `sys_job_logs` 准确记录成功耗时与失败堆栈；验证 `timeout_ms` 超时中止、`retry_attempts` 重试、双 Worker 副本并发下同一调度时刻仅执行一次、日志多条件筛选分页、无 **Permission** 返回 `403`、**Audit Log** 写入以及 `close()` 正常排空；同步文档站（`apps/web`）中执行管线与任务日志章节，并确保 `pnpm check`、`pnpm openapi:check`、`pnpm --filter web build` 与受影响工作区测试全绿

**Resolution note:** 已落地 `sys_job_logs` 表与 `0010_add_sys_job_logs.sql` 迁移、统一 BullMQ Worker（`apps/api/src/modules/jobs/worker.ts` 与独立进程入口 `apps/api/src/worker.ts`，含 `AbortController` 超时防未捕获 rejection、共享 `closePromise` 排空、`@workspace/shared` `redactSensitiveText` 脱敏与 `onFinalFailure` 钩子）、手动触发与日志查询 OpenAPI、`/monitor/jobs` 联动动作与 `/monitor/job-logs` 筛选/详情抽屉页面及文档；双轴 Code Review 发现项已全部修复并通过单元与 Testcontainers 集成测试。
