# 03: 优雅停机全链路排空、探针摘流与独立生产迁移入口

**What to build:** 发布工程师在滚动发版或重启后端实例时，向 API 或独立 Worker 发送 `SIGTERM` / `SIGINT` 能够实现零中断平滑停机：健康检查立即进入 `draining` 状态供边缘反代摘流，服务停止接收新 HTTP 连接，向所有活跃 SSE 客户端发送优雅关闭通知并断开连接（管理端平滑重连而不误弹被强退提示），等待正在执行的 **Scheduled Job** 与 **Export Job** 完成落盘，刷新日志/链路/Sentry 遥测缓冲，最后关闭 PostgreSQL 连接池与全部 Redis 连接并以退出码 `0` 退出（超限时输出结构化诊断并强退）。同时，数据库迁移由独立的生产级迁移命令行在发版前置步骤中单次执行，应用启动代码绝不自动跑迁移。

**Blocked by:** 01: 结构化请求日志（Pino）与 OpenTelemetry 全链路追踪（含慢 SQL 标记）, 02: 前后端 Sentry 异常告警与 SourceMap 构建上传闭环

**Status:** resolved

- [x] 后端健康检查支持 `draining` 状态：收到停机信号后立即将 `/api/health` 切换为 `503` 及 `status: "draining"`，同步更新 OpenAPI 契约并通过 `openapi:check` 零漂移校验
- [x] 优雅停机编排严格按序执行：切换 `draining` 探针 → 停止接收新 HTTP 连接 → 向活跃 SSE 流广播服务端优雅关闭事件并断开流 → 等待运行中的 **Export Job** 与 **Scheduled Job** Worker 排空完成 → 刷新 OpenTelemetry 与 Sentry 遥测缓冲 → 关闭 PostgreSQL 连接池与全部 Redis 连接 → 以退出码 `0` 退出
- [x] 停机管理器具备全局总超时保底看门狗：若某阶段超时卡死，使用结构化日志输出当前停留阶段诊断信息后强制以非零退出码退出，防止容器僵死
- [x] 共享实时事件协议新增服务端关闭/排空事件类型；管理端 SSE 订阅客户端识别该事件后仅触发平滑重连，不误触发强退弹窗或清空当前 **Session**
- [x] 数据层提供不依赖开发期 `drizzle-kit` 的独立生产迁移可执行入口（直接使用运行时迁移能力、具备并发迁移锁保护、执行完毕后可靠释放连接池并返回明确退出码），且与根目录 `db:migrate` 流程保持一致
- [x] 通过静态与行为守卫测试强制验证：API 与独立 Worker 启动入口绝不导入或调用数据库迁移函数
- [x] 编写基于真实子进程与 Testcontainers（PostgreSQL 17 + Redis 7）的优雅停机集成测试：启动真实后端进程，同时维持一个活跃 SSE 连接与一个执行中的 BullMQ 任务，发送真实 `SIGTERM` 后验证健康检查切为 `draining`、SSE 客户端收到关闭通知并断开、进行中的任务完整执行并持久化执行日志、进程最终以退出码 `0` 退出；全仓格式、Lint、OpenAPI 检查、Typecheck 与测试通过

**Resolution note:** 已完成 `/api/health` `503 draining` 探针与 OpenAPI 契约同步、共享 `server.shutdown` 实时事件协议及管理端静默重连、有序停机编排（`markDraining` → `drainDelayMs` → HTTP 停收 → SSE `server.shutdown` 广播排空 → BullMQ Worker 排空 → OTel/Sentry/Pino 刷新 → Redis/PG 关闭 → 退出码 `0`）与全局超时看门狗、不依赖 `drizzle-kit` 的 `@workspace/db` 咨询锁保护独立生产迁移 CLI（`db:migrate` / `db:migrate:prod`）、启动期零迁移静态守卫，以及真实子进程 + Testcontainers `SIGTERM` 集成测试与独立迁移集成测试（全部通过）。
