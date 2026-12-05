# Spec 06: 服务端实时推送（SSE）与系统监控大盘

**Status:** ready-for-agent
**Depends on:** 04-system-dictionaries-configs-notices, 05-audit-logs-and-api-security
**Related ADRs:** ADR-0001, ADR-0003

## Problem Statement

纯“请求—响应”模式下，中后台管理员强制踢人下线、发布全员 **Notice** 或后台异步导出完成时，前端只能靠高频轮询或等用户下次点击接口才能感知，既浪费带宽又损害交互体验；同时，运维人员也缺少对标若依的“在线用户、缓存监控、服务监控”三大只读与治理面板来及时洞察系统运行态。

## Solution

基于 Hono 原生 `streamSSE` 与 ioredis Pub/Sub 搭建支持多副本水平扩展的服务端单向实时推送通道（经 Caddy 禁用缓冲直达浏览器），第一时间串联“管理员强退即时弹窗”与“公告发布红点提醒”两类实时场景（并为 Spec 08 异步 **Export Job** 完成通知提供统一事件总线）；同时交付“在线用户（查询与强退）”、“缓存监控（严格使用非阻塞 `SCAN` 按命名空间巡检与清理）”与“服务监控（`systeminformation` 采集 + ECharts 仪表盘）”三大监控模块。

## User Stories

1. 作为已登录 **User**，我希望打开 `apps/admin` 后浏览器自动与后端建立受鉴权的 SSE 长连接，并在网络闪断后自动重连，以便实时接收系统推送通知而无需前端高频轮询。
2. 作为已登录 **User**，当管理员强制吊销我的 **Session** 或停用我的账号时，我希望浏览器在 1–2 秒内立即弹出醒目的下线提示并引导跳转至登录页，以便清晰获知下线原因而非在页面上莫名遭遇连续报错。
3. 作为已登录 **User**，当管理员发布新的 **Notice** 时，我希望顶栏通知图标立即亮起未读红点并更新未读数（联动 Spec 04 已读模型），以便无需手动刷新页面就能第一时间看到重要公告。
4. 作为运维管理员，我希望在“在线用户”页面按用户名、IP 等条件分页查询当前所有活跃 **Session**，并可一键强退指定 **Session** 或某 **User** 的全部 **Session**（受 **Permission** 守卫保护，且禁止非 **Super Admin** 强退 **Super Admin**），以便及时处置异常会话。
5. 作为运维管理员，我希望在“缓存监控”页面查看 Redis 基础运行信息（内存占用、键总数、命中率、运行时长），按业务命名空间前缀（如认证会话、权限快照、字典缓存、参数缓存、限流/幂等键）分页浏览缓存键、查看单键 TTL 与值预览，并支持按单键或按命名空间安全清理，以便排查缓存问题而不阻塞 Redis 主线程。
6. 作为 **Super Admin**，我希望在“服务监控”页面通过 ECharts 仪表盘和指标卡片直观查看宿主机 CPU 负载、内存使用率、磁盘占用以及 Node.js 进程运行时间与堆内存占用，并支持手动刷新或可控间隔自动刷新，以便快速判断 API 节点健康度。
7. 作为运维架构师，我希望当 `apps/api` 部署多个副本时，在副本 A 触发强退或发布公告，连接到副本 B 的浏览器 SSE 客户端同样能实时收到推送事件，以便实时推送不因多副本部署而失效。

## Implementation Decisions

- **SSE 实时推送与多副本广播（`apps/api` & `apps/admin`）**：
  - 在 `apps/api` 使用原生 Hono `streamSSE` 暴露实时事件流端点（`/api/events/stream`），必须经过 `authMiddleware` 鉴权，连接建立后按当前 `userId` / `sessionId` 以及全局广播频道订阅 Redis Pub/Sub，并定时发送心跳注释帧防止代理超时断连；连接断开或客户端 abort 时严格释放订阅监听器防止内存泄漏。
  - 利用独立于常规命令连接的 ioredis 订阅客户端承载 Pub/Sub，确保多副本部署下任意实例发布的事件（`session.revoked`、`notice.published`、`export.completed`）都能跨实例实时送达目标浏览器。
  - 验证本地 Vite 代理与生产 Caddy `flush_interval -1` 规则均可实时透传事件流无代理层缓冲积压。
  - 统一规范事件契约类型定义于 `@workspace/shared`；`apps/admin` 在受保护布局挂载单一全局 SSE 订阅管理，收到对应事件后分别触发强退弹窗并清理本地态、刷新公告未读 Query 缓存或弹出 Toast 下载提醒。
- **在线用户管理模块（`monitor/online`）**：
  - 后端在 `apps/api` 经过 `requirePermission` 校验后，在服务端内部聚合查询 Better Auth 活跃会话与关联 **User** / **Department** 信息；强退接口调用 Better Auth 吊销目标 **Session**，写入 **Audit Log**，并立即向被踢 **Session** 推送 `session.revoked` SSE 事件。
  - 同样遵循防提权不变量：非 **Super Admin** 不可强退 **Super Admin** 会话，也不可越过 **Data Scope** 强退他部门用户会话。
- **非阻塞缓存监控模块（`monitor/cache`）**：
  - 严格禁止任何 `KEYS *` 命令，所有键浏览与按前缀批量清理必须基于 `ioredis` 游标式 `SCAN`（配合 `COUNT` 限额分页）与 `UNLINK`（异步非阻塞删除）实现。
  - 仅向受权管理员暴露受控命名空间目录（并对包含敏感会话/令牌的键的值预览进行脱敏处理，禁止明文泄露他人 Session Token）。
- **服务监控模块（`monitor/server`）**：
  - 引入 `systeminformation` 采集宿主机 CPU、内存、文件系统与 Node.js 进程内存/版本/运行时间，严格限制为仅 **Super Admin**（或持有专用运维 **Permission**）只读访问；对高频采样做短周期（如 3–5 秒）内存节流，避免频繁刷新压垮系统采集调用。
  - `apps/admin` 集成 ECharts 封装响应式指标仪表盘与资源使用率图表。

## Testing Decisions

- **测试原则**：重点验证 SSE 经 Redis Pub/Sub 的端到端实时投递与断开资源释放、非阻塞 `SCAN` 行为、会话强退联动以及严格的权限与脱敏边界。
- **测试接缝与覆盖模块**：
  - 后端集成测试（Hono `app.request()` + Testcontainers PostgreSQL 17 & Redis 7）：
    - 未认证连接 SSE 端点返回 `401`；认证连接建立后，通过另一独立发布端向 Redis Pub/Sub 发送 `session.revoked` 与 `notice.published` 事件，流式响应立即收到标准格式 SSE 帧。
    - 在线用户查询与强退：强退后目标 **Session** 立即失效（下次请求 `401`）、写入 **Audit Log** 且目标 SSE 通道收到强退事件；非 **Super Admin** 强退 **Super Admin** 返回 `403`。
    - 缓存监控：向 Redis 写入多批测试键后验证基于 `SCAN` 的分页遍历与 `UNLINK` 清理，校验敏感会话键的值预览已脱敏且无权用户返回 `403`。
    - 服务监控：验证返回结构符合 OpenAPI 契约且非授权用户被拒绝。
  - 代理透传验证：经由本地 Vite 同源代理与生产 Caddy 配置验证 SSE 事件无缓冲即时抵达客户端。

## Out of Scope

- 不引入双向 WebSocket 网关或即时聊天功能。
- 不包含分布式链路追踪与慢 SQL 监控（归属 Spec 09 的 OpenTelemetry 与 Sentry）。
- 不包含异步导出任务本身的生成逻辑（归属 Spec 08，本 Spec 仅预留标准 `export.completed` SSE 事件契约与前端监听）。

## Further Notes

- SSE 连接池在优雅停机阶段（Spec 09）需统一注册活跃连接清单，收到停机信号时主动通知客户端断开并结束响应流，避免进程被长连接挂死。
