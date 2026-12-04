# Spec 07: 动态定时任务与异步作业调度（BullMQ）

**Status:** ready-for-agent
**Depends on:** 05-audit-logs-and-api-security, 06-realtime-sse-and-monitor
**Related ADRs:** ADR-0001, ADR-0003

## Problem Statement

企业中后台需要可靠运行各类周期性运维任务（如清理过期导出文件、定期汇总统计、外部数据同步）与后台异步作业，并允许运维人员在界面上动态调整 Cron 表达式、暂停/恢复任务、手动触发单次执行以及排查历史失败堆栈。若使用进程内 `node-cron`，在多副本部署下会出现重复并发执行，且重启即丢失调度状态与失败重试能力。

## Solution

复用现有 Redis 基础设施引入 BullMQ（Job Scheduler + Worker）与受 **Super Admin** 保护的 `@bull-board/hono` 队列看板，构建持久化元数据表 `sys_jobs` 与执行记录表 `sys_job_logs`；在后端建立白名单化的任务处理器注册表（杜绝动态代码执行安全漏洞），实现动态增删改 Cron、启停调度、手动立即触发、失败重试与多副本防重执行；同时提供可选降级的邮件通知适配器用于任务失败告警；在 `apps/admin` 交付完整的定时任务与执行日志管理界面。

## User Stories

1. 作为运维管理员，我希望在“定时任务”页面查看全部 **Scheduled Job** 列表（名称、所属分组、白名单处理器标识、Cron 表达式、参数载荷、当前启用/暂停状态与下次触发时间），以便全局掌握后台自动化作业。
2. 作为运维管理员，我希望新增或编辑一个 **Scheduled Job**（从受信任的白名单处理器列表中选择，校验 Cron 表达式合法性与 JSON 参数 Schema），保存后无需重启服务即可在 BullMQ 调度器中实时生效，以便灵活编排周期作业。
3. 作为运维管理员，我希望一键暂停或恢复任意 **Scheduled Job**，并可点击“立即执行一次”手工触发任务，以便在运维窗口临时停跑或补跑数据。
4. 作为运维管理员，我希望每次 **Scheduled Job** 执行（无论定时触发还是手工触发）都在 `sys_job_logs` 中完整记录开始时间、结束时间、耗时、执行状态（成功/失败）、输出摘要与完整错误堆栈，并支持在前端按任务、状态、时间筛选查看详情，以便快速排查任务失败原因。
5. 作为安全管理员，我希望后台禁止通过页面输入任意 shell 命令或动态反射调用未注册方法，仅允许调度后端显式注册的白名单处理器并按任务配置限制超时与重试次数，以便根治类似若依 Quartz 反射注入的远程代码执行漏洞。
6. 作为 **Super Admin**，我希望在受保护路径访问 `@bull-board/hono` 运维面板查看底层队列积压、延迟任务、失败死信与重试状态，而普通 **User** 与匿名访问者均被严格拒绝，以便深度诊断异步队列健康度。
7. 作为运维架构师，我希望在多副本部署 `apps/api` 时，同一时刻到点的 **Scheduled Job** 在整个集群内只被执行一次，且当任务在重试耗尽后最终失败时，能够通过可选邮件通知适配器发送告警（本地未配置邮件凭据时降级为结构化错误日志），以便兼顾集群一致性与无痛本地运行。

## Implementation Decisions

- **持久化模型（`@workspace/db`）**：
  - `sys_jobs`（`id BIGINT IDENTITY`、`name`、`job_group`、`handler_key TEXT NOT NULL`、`cron_expression TEXT NOT NULL`、`payload JSONB`、`status` 启用/暂停、`retry_attempts INT DEFAULT 3`、`timeout_ms INT`、`remark`、`created_by TEXT REFERENCES "user"(id)`、`created_at`、`updated_at`）。
  - `sys_job_logs`（`id BIGINT IDENTITY`、`job_id BIGINT REFERENCES sys_jobs(id) ON DELETE CASCADE`、`handler_key`、`trigger_type` 定时/手动、`status` 运行中/成功/失败、`duration_ms INT`、`result_summary TEXT`、`error_stack TEXT`、`started_at TIMESTAMPTZ`、`finished_at TIMESTAMPTZ`），为 `(job_id, started_at)` 建立查询索引。
- **白名单处理器注册表与 BullMQ 调度同步（`apps/api`）**：
  - 严禁字符串反射执行；所有可执行任务处理器必须在后端显式注册（包含 `handlerKey`、中文描述、参数 Zod v4 Schema 与异步执行函数），并通过接口向前端提供可选处理器清单。
  - 利用 BullMQ Job Scheduler（`upsertJobScheduler` / `removeJobScheduler`）将 `sys_jobs` 中的启用任务同步到 Redis 调度器：服务启动时做一次幂等对账同步，前端增删改/启停任务时在数据库事务提交后立即同步 BullMQ 调度器，并挂载 `auditLog` 留痕。
  - 手动立即执行接口向同一队列追加一次性即时 Job（标记 `triggerType = 'MANUAL'`），共用统一 Worker 执行管线与 `sys_job_logs` 记录逻辑。
  - 内置首批实用处理器示例（如系统健康巡检示例任务、为 Spec 08 准备的过期导出文件清理占位/注册入口），便于测试与立即可用。
- **队列看板安全隔离**：
  - 挂载 `@bull-board/hono` 至受保护管理路径，强制经过 `authMiddleware` 且校验仅 **Super Admin** 可访问（普通用户返回 `403`）。
- **可选邮件通知适配器**：
  - 抽象统一邮件通知接口，支持通过环境变量切换 Resend 或 Nodemailer（SMTP），未配置邮件凭据时自动降级为结构化日志输出，不阻塞启动或任务执行；用于承接 **Scheduled Job** 最终失败告警（以及后续账号通知扩展）。
- **前端界面（`apps/admin`）**：
  - 交付“定时任务”管理页（CRUD、Cron 常用预设与合法性预览、启停开关、立即执行按钮、链接跳转至执行日志）与“任务日志”查询页（含错误堆栈详情抽屉），以及面向 **Super Admin** 的队列看板入口。

## Testing Decisions

- **测试原则**：使用真实 Redis 7 与 PostgreSQL 17 容器验证 BullMQ 调度同步、Worker 真实消费、执行日志落盘、白名单拒绝非法处理器与权限门禁，不 Mock BullMQ 核心流转。
- **测试接缝与覆盖模块**：
  - 后端集成测试（Hono `app.request()` + Testcontainers PostgreSQL 17 & Redis 7）：
    - 创建/更新/暂停/恢复/删除 **Scheduled Job** 时，验证数据库记录与 BullMQ Job Scheduler 状态实时保持一致；非法 Cron 表达式或未注册 `handler_key` 返回 `400`。
    - 触发“立即执行一次”（成功处理器与故意抛错处理器各一），验证 Worker 消费完成后 `sys_job_logs` 准确写入成功耗时或失败堆栈，且失败通知在无邮件凭据时优雅降级不崩溃。
    - 验证 `@bull-board/hono` 路径对未登录返回 `401`、对非 **Super Admin** 返回 `403`、对 **Super Admin** 正常放行。
    - 验证所有定时任务变更接口受 **Permission** 守卫保护并写入 **Audit Log**。

## Out of Scope

- 不包含工作流编排（DAG 多任务编排）或分布式 MapReduce 计算框架。
- 不包含面向普通用户的业务级邮件营销群发功能。
- 不包含 Worker 收到 `SIGTERM` 时的全套容器优雅停机编排（将在 Spec 09 统一收口，但本 Spec 的 Worker 需暴露干净的 `close()` 排空方法供 Spec 09 调用）。

## Further Notes

- BullMQ Worker 应与 HTTP 路由共享清晰封装，支持未来在负载增大时通过独立启动命令拆分为独立 Worker 进程运行而无需改动业务处理器代码。
- 本 Spec 建立的 BullMQ 队列基础设施将直接被 Spec 08 的大表格异步 **Export Job** 复用。
