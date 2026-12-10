# Spec: 日志留存自动清理任务（Log Retention Auto-Cleanup）

**Status:** ready-for-agent
**Depends on:** 04-system-dictionaries-configs-notices, 05-audit-logs-and-api-security, 07-async-jobs-and-scheduler, 08-object-storage-and-excel-io
**Related ADRs:** ADR-0001, ADR-0006

## Problem Statement

当前平台在生产长期运行中存在一处明显的运维存储缺口：系统已为异步 **Export Job** 产物与临时文件提供了基于 **System Config** 与每日 **Scheduled Job** 的自动清理闭环，但三类持续追加写入的核心运行日志表（**Audit Log**、**Login Log** 与 **Job Log**）没有任何留存期限与自动清理机制：

1. **Audit Log** 记录所有后台状态变更写操作并包含脱敏后的请求体与 `before/after` Diff，数据体量随使用时长线性膨胀，长期运行会拖慢检索并耗尽数据库磁盘。
2. **Login Log** 记录全部成功与失败的认证尝试，面对暴力探测或异常登录流量时会快速累积大量历史记录。
3. **Job Log** 记录每一次定时与手动调度执行（含摘要与最长 16KB 的错误堆栈）；尽管 BullMQ Redis 队列侧已限制完成与失败队列的保留上限，PostgreSQL 侧的 **Job Log** 却无任何裁剪机制，高频巡检类 **Scheduled Job** 一年内即可累积十万级以上无效历史行。
4. 另一方面，不同企业与合规基线对各类日志的留存要求差异显著（例如合规场景常要求 **Audit Log** 至少留存 180 天甚至永久保留，而 **Job Log** 往往只需保留 30 天），需要无需重新部署即可在线调整留存策略并具备防误删护栏的统一清理能力。

## Solution

完全复用现有 BullMQ 定时调度框架、白名单任务处理器注册表与 **System Config** 运行时缓存体系，对齐既有导出文件过期清理任务的运维交互模式，交付一套轻量、可控、零新增数据库迁移的在线日志留存自动清理能力：

1. **三项可热更新的内置留存配置**：在系统初始化播种阶段幂等写入 `sys.log.auditRetentionDays`（默认 `180` 天）、`sys.log.loginRetentionDays`（默认 `90` 天）与 `sys.log.jobRetentionDays`（默认 `30` 天）三项内置 **System Config**，支持 `0..3650` 天范围，其中 `0` 表示永久保留并跳过对应表的自动清理；管理员在「系统参数」页面修改后即时失效 Redis 缓存并同步生效。
2. **单一内置每日清理任务**：新增白名单处理器 `cleanup-expired-logs` 与一条默认启用的内置每日 **Scheduled Job**（每日 `04:00 UTC` 执行，与 `03:00 UTC` 的导出清理错峰），在单次执行中依次按留存窗口清理 **Audit Log**、**Login Log** 与终态 **Job Log**，复用现有「定时任务」与「任务日志」页面完成试运行（`dryRun`）、参数覆盖、启停、手工触发与执行摘要审阅。
3. **生产级分批删除与防误删护栏**：采用小批次短语句循环删除并设单表防饥饿上限与超时优雅中止机制，避免长事务锁表与 WAL 突增；对 **System Config** 增加写时整数校验，同时在任务运行时执行 fail-safe 防护——当配置值被异常破坏时拒绝按默认值静默误删，仅跳过该表并上报任务失败告警。

## User Stories

1. 作为运维管理员，我希望系统开箱即预置 **Audit Log**、**Login Log** 与 **Job Log** 的默认留存天数 **System Config** 及每日自动清理 **Scheduled Job**，以便无需手工编排即可防止生产数据库日志表无限膨胀。
2. 作为运维管理员，我希望重复执行系统初始化播种脚本时，既不会重复创建内置留存 **System Config** 与内置日志清理 **Scheduled Job**，也不会覆盖我在后台修改过的留存天数、Cron 表达式或启停状态，以便安全地重复运行部署升级脚本。
3. 作为合规管理员，我希望 **Audit Log** 的默认留存期为 `180` 天、**Login Log** 为 `90` 天、**Job Log** 为 `30` 天，以便在兼顾存储成本的同时开箱满足常见企业安全审计基线。
4. 作为合规管理员，我希望能够将任意一类日志（尤其是 **Audit Log**）的留存天数设为 `0`，使其永久保留并跳过自动清理，同时不影响另外两类日志的正常清理，以便在不暂停整个清理任务的前提下满足严格留存合规要求。
5. 作为运维管理员，我希望在「系统参数」页面修改任意日志留存天数后，无需重启 API 或 Worker 服务，下一次定时或手动执行清理任务时立即按最新配置生效，以便灵活响应存储告警或合规策略调整。
6. 作为运维管理员，我希望在「系统参数」页面将三项日志留存配置误填为非纯数字、负数、带单位后缀（如 `30d`、`never`、`-1`）或超出 `0..3650` 范围的值时，接口直接拦截并返回 `400` 校验错误，以便在保存当下及时纠正误输入。
7. 作为合规管理员，我希望即使数据库中的某项日志留存配置被绕过后台接口直接改坏为非法值，清理任务也绝不静默回退到默认值而误删历史日志，而是自动跳过该表不删任何行，并在执行结束时标记任务失败触发告警，以便遵循「宁可漏删、绝不误删」的安全原则。
8. 作为运维管理员，我希望当某项内置留存 **System Config** 行在数据库中意外缺失（例如未重跑播种脚本的升级环境）时，清理任务能安全回退到内置默认天数（`180 / 90 / 30`）继续运行，并在摘要中注明配置来源为 `default`，以便平滑兼容增量升级。
9. 作为运维管理员，我希望在正式启用更短留存期之前，能够把清理任务的 `payload` 设为 `dryRun: true` 并通过「立即执行一次」进行只读试运行，查看各表有效留存天数、配置来源与预计将被清理的行数，且不删除任何数据库记录，以便先评估清理影响面。
10. 作为运维管理员，我希望能够通过任务 `payload` 临时传入单次覆盖参数（`auditRetentionDays`、`loginRetentionDays`、`jobRetentionDays`、`batchSize`、`maxDeletePerTable`），覆盖对应的 **System Config** 或默认批次设置，以便在紧急释放磁盘空间时做定向调优而不改动全局配置。
11. 作为数据库运维工程师，我希望日志清理按小批次独立短删除语句循环执行（默认每批 `5,000` 行），避免单条超大 `DELETE` 触发长时间行锁、WAL 突发与 autovacuum 抖动，以便清理作业在生产低峰期平稳运行。
12. 作为数据库运维工程师，我希望单次运行对每张表设置单轮最大删除行数上限（默认 `100,000` 行），当某张表存在海量历史积压时自动在上限处收手并在摘要中标明「本轮已达上限，剩余待下次继续」，既防止第一张表饿死后两张表，又能随每日调度平滑排空积压。
13. 作为运维管理员，我希望当清理任务因超长积压触发 `timeoutMs` 超时信号时，任务能够在批与批之间立即优雅中止并保留已提交批次的清理成果，而不是整轮回滚白做功，以便下一次执行接着推进剩余数据。
14. 作为运维管理员，我希望清理 **Job Log** 时仅清理已进入终态（`success` 或 `failed`）的过期记录，绝不删除正在运行（`running`）或待执行（`pending`）的记录（包括清理任务自身当次运行记录），以便避免破坏执行中作业的日志更新与异常僵尸任务排查。
15. 作为运维管理员，我希望清理任务采用单表错误隔离策略：即使某一张表因配置非法或临时数据库异常导致清理失败，另外两张表仍能完成当轮清理，并在任务末尾汇总所有表的结果与错误信息将本次 **Job Log** 记为 `failed`，以便第一时间通过既有失败告警通道感知异常。
16. 作为安全审计员，我希望系统不暴露面向前台或操作员的日志单条/手工删除 HTTP 接口，**Audit Log** 与 **Login Log** 依然保持追加写与防人工篡改语义，仅经由受控的 **Scheduled Job** 按留存策略自动淘汰；同时管理员修改留存配置与手工触发清理任务的操作均通过既有路由完整留痕于 **Audit Log**。
17. 作为运维管理员，我希望在「任务日志」页面查看每次日志清理的 **Job Log** 摘要时，能够一目了然看到三张表各自生效的留存天数、配置来源（`payload` / `config` / `default`）、是否跳过（如 `0` 永久保留或配置非法）、扫描/删除行数以及是否触达单次上限截断，以便审计清理效果与排障。
18. 作为运维管理员，我希望日志清理定时任务默认安排在每日 `04:00 UTC`，与每日 `03:00 UTC` 的导出文件过期清理任务错开执行窗口，以便分散凌晨数据库与 Worker 负载。

## Implementation Decisions

- **共享契约与常量归属（`@workspace/shared`）**：
  - 在共享包集中定义日志留存配置键常量（`sys.log.auditRetentionDays`、`sys.log.loginRetentionDays`、`sys.log.jobRetentionDays`）、默认留存天数（`180`、`90`、`30`）、合法留存天数范围（`0..3650`）、默认批大小（`5,000`，允许范围 `100..20,000`）与默认单轮单表上限（`100,000`，允许范围 `1,000..1,000,000`），供数据层播种、API 配置校验、清理引擎与集成测试单一真相共享，避免硬编码漂移。
- **幂等播种扩展（`@workspace/db`）**：
  - 零数据库 Schema 变更、零 SQL 迁移文件：`sys_audit_logs` 已有 `created_at` 索引，`sys_login_logs` 已有 `created_at` 索引，`sys_job_logs` 已有 `(status, started_at)` 复合索引可直接服务于终态过滤删除。
  - 在核心初始化播种逻辑中追加 3 条 `isBuiltin: true` 的内置 **System Config**（`onConflictDoNothing` 按 `config_key` 幂等）与 1 条内置启用状态 **Scheduled Job**（名称与分组归属 `system`、`handlerKey` 为 `cleanup-expired-logs`、`cronExpression` 为 `0 4 * * *`、`payload` 为 `{ dryRun: false }`、`retryAttempts: 3`、`timeoutMs: 300_000`，按 `(job_group, name)` 幂等，绝不覆盖既有运维修改）。
- **System Config 写时校验与严格整数读取（`configs` 模块）**：
  - 在 **System Config** 创建与更新流程中，针对内置留存配置键声明式接入写时值校验：三项 `sys.log.*RetentionDays` 必须严格匹配非负整数语法（`/^\d+$/`，拒绝 `"30d"`、负号、小数或非数字文本）且数值落在 `0..3650` 内，否则抛出 `400 Bad Request` 领域错误。
  - 扩展运行时配置读取器（`ConfigRuntimeReader`），提供严格整数解析语义：统一拒绝带尾随字符的宽松 `parseInt` 行为，并能明确区分「配置行缺失（`missing`）」、「配置行存在且合法（`config`）」与「配置行存在但值非法或越界（`invalid`）」，使日志清理引擎可据此实施 fail-safe 策略，同时保持既有导出清理调用方兼容。
- **日志留存清理核心引擎（`logs` 模块）**：
  - 在 `logs` 模块内聚实现 `executeExpiredLogsCleanup`，顺序处理三张目标表（`sys_audit_logs`、`sys_login_logs`、`sys_job_logs`），不触碰 `sys_export_jobs` 或认证会话表。
  - **留存天数解析优先级**：`payload` 显式覆盖（来源 `payload`）> **System Config** 有效值（来源 `config`）> 配置行缺失时的内置默认值（来源 `default`）。当解析结果为 `0` 时标记该表为「永久保留跳过」，不执行查询或删除。
  - **Fail-safe 与分表错误隔离**：当某表未提供 `payload` 覆盖且对应 **System Config** 行存在但值为 `invalid` 时，跳过该表不删任何行并记录表级错误；同理，若某张表在计数或删除期间抛出数据库异常，记录该表错误并继续处理后续表。三张表处理完毕后，若存在任意表级错误（且非超时中断之外的失败），在输出完整三表进度摘要的同时抛出汇总错误，使 Worker 将本次 **Job Log** 记为 `failed` 并触发既有最终失败告警。
  - **分批删除与超时响应**：
    - 截止时间统一按 UTC 滑动窗口计算：`cutoff = now - retentionDays * 86_400_000`（过滤条件 `<= cutoff`）。
    - `sys_audit_logs` 按 `created_at <= cutoff`、`sys_login_logs` 按 `created_at <= cutoff`、`sys_job_logs` 按 `status IN ('success', 'failed') AND started_at <= cutoff` 筛选；后者直接利用现有 `(status, started_at)` 复合索引且天然保护 `running`/`pending`（含本次清理任务自身）记录。
    - `dryRun: true` 模式对每张待清理表执行一次只读 `COUNT(*)` 统计，零写操作。
    - `dryRun: false` 模式采用独立短语句循环删除：每批从符合条件的行中按主键（配合时间条件）选取最多 `min(batchSize, remainingAllowance)` 条执行 `DELETE`，逐批提交，直至某批实际删除数小于批请求数（已排空）或累计删除达到 `maxDeletePerTable`（标记 `truncated: true`）。
    - 每批开始前检查 `AbortSignal`（`signal?.aborted`）；一旦触发超时中止信号，立即停止后续批次并抛出中止错误，已提交批次保持落盘不回滚。
- **白名单处理器注册（`jobs` 模块）**：
  - 在内置白名单处理器注册表中新增 `BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_LOGS = "cleanup-expired-logs"`，注册严格 Zod v4 `payloadSchema`（`.strict()` 拒绝未知字段）：
    - `dryRun`：布尔值，默认 `false`
    - `auditRetentionDays` / `loginRetentionDays` / `jobRetentionDays`：可选整数，`0..3650`
    - `batchSize`：可选整数，`100..20000`
    - `maxDeletePerTable`：可选整数，`1000..1000000`
  - 处理器执行时将 `ctx.db`、`ctx.configReader`、`ctx.signal` 透传给 `executeExpiredLogsCleanup`，并返回结构化中文摘要字符串写入本次 **Job Log** 的 `result_summary`；不伪造写入 `sys_audit_logs`。
- **HTTP 与前端界面边界**：
  - 零新增 HTTP 路由、零 OpenAPI 契约破坏性改动、零 Admin 前端页面新增；运维通过现有 `/system/configs`、`/monitor/jobs` 与 `/monitor/job-logs` 完成全生命周期管理。
  - 同步更新文档站（`apps/web`）中定时任务内置处理器清单与审计日志留存治理说明。

## Testing Decisions

- **测试原则**：只测试系统的外部可观察行为（HTTP 状态码、数据库真实行留存/删除结果、Redis 参数缓存实时刷新、BullMQ Worker 真实调度消费、**Job Log** 落盘状态与摘要、最终失败告警触发），不测试私有辅助函数或内部循环细节。
- **主测试接缝（单一高层集成测试边界，复用 `ApiTestHarness`）**：
  - 新增日志留存清理后端集成测试，基于真实 PostgreSQL 17 + Redis 7 Testcontainers + 完整 Hono `app.request()` + 真实 BullMQ Scheduled Jobs Worker（无需启动对象存储容器），端到端验证：
    1. **幂等播种与调度对账**：验证 3 项内置 `sys.log.*RetentionDays` **System Config**（`180/90/30`、`isBuiltin: true`）与 `cleanup-expired-logs` 启用状态 **Scheduled Job**（`0 4 * * *`）被准确播种，重跑播种无重复且不覆盖运维修改。
    2. **写时配置校验与缓存同步**：经由 `/api/configs/:id` 更新配置，验证非法值（`"never"`、`"-1"`、`"30d"`、`"3651"`）返回 `400`；合法值及 `"0"` 返回 `200` 且立即刷新缓存生效。
    3. **`dryRun: true` 只读预览**：构造三张表的新旧混合测试数据（含 `running`/`pending`/`success`/`failed` **Job Log**），经 `/api/monitor/jobs/:id` 更新载荷并调用 `/api/monitor/jobs/:id/run` 触发真实 Worker 执行，验证摘要准确报告各表扫描数且三张表零行被删。
    4. **真实清理与终态保护**：切换 `dryRun: false` 执行，验证过期 **Audit Log**、过期 **Login Log** 及过期终态（`success`/`failed`）**Job Log** 被精准删除；未过期记录及 `running`/`pending`（含清理任务自身当次运行）**Job Log** 完整保留；不向 `sys_audit_logs` 伪造后台清理记录。
    5. **`0` 永久保留、覆盖优先级与缺失回退**：验证将某表配置设为 `"0"` 后跳过该表；验证 `payload` 覆盖优先于 **System Config**；验证配置行被删除时安全回退默认天数并标注 `default`。
    6. **分批删除、上限截断与超时中止**：使用小 `batchSize` 与 `maxDeletePerTable` 验证多批删除与截断后二次运行续删；验证已中止/超时的 `AbortSignal` 立即停止后续批次并保留已提交进度。
    7. **非法配置 fail-safe 与错误隔离**：向数据库人为写入非法字符串破坏某项留存配置值，触发任务执行后验证该表零行被删、其余两张合法表仍正常完成清理、本次 **Job Log** 记为 `failed` 且触发最终失败告警回调。
- **既有测试复用与同步回归**：
  - 在既有定时任务注册表单元测试套件中补充 `cleanup-expired-logs` 处理器注册与 `payload` Zod Schema 合法/越界/未知字段校验。
  - 同步更新数据层与权限集成测试中关于内置 **System Config** 播种数量的既有断言。
- **参考先例（Prior Art）**：
  - 端到端清理任务、配置联动与 `dryRun` 测试直接参照 `exports-cleanup.integration.test.ts` 与 `monitor-job-alerts.integration.test.ts` 模式。
  - 白名单注册表与载荷 Schema 校验参照 `registry-and-cron.test.ts` 模式。

## Out of Scope

- **日志冷归档（导出至 S3 / RustFS 或外部归档存储）**：本期仅执行数据库在线清理，不生成冷归档文件。
- **PostgreSQL 原生声明式分区表（`PARTITION BY RANGE`）与 `DROP PARTITION` 裁剪**：当前中后台体量通过分批短语句删除即可平稳覆盖，不引入复合主键与迁移复杂度。
- **非三类日志表的历史记录清理**：不包含 `sys_export_jobs` 历史元数据行物理删除，也不包含 Better Auth `session` / `verification` 认证会话表清理。
- **专用日志手工清理 HTTP 接口与前端清理按钮**：遵循追加写审计约束，不在 `/logs/audit`、`/logs/login` 或 `/monitor/job-logs` 页面增加手工删除入口。
- **僵尸 `running` / `pending` **Job Log** 自动回收**：Worker 异常崩溃遗留的卡死状态属于作业运行时故障恢复议题，不在日志留存清理职责内。
- **多租户按 **Tenant** 差异化留存策略**：遵循 ADR-0006，单租户阶段保持全局 **System Config**，多租户差异化留存归属后续多租户演进阶段。

## Further Notes

- 领域术语定义已同步更新至根目录 `GLOSSARY.md`（明确 **Audit Log** / **Login Log** 的追加写与留存淘汰边界，并补充 **Job Log** 规范词条）。
- 本能力易于逆转（可随时将任意配置设为 `0` 或暂停 **Scheduled Job**），无需新增 ADR；落地实现时同步补齐文档站对应章节并确保静态文档预渲染与 `pnpm check` 全绿。
