# Spec 09: 可观测性、代码生成脚手架与生产交付体系

**Status:** ready-for-agent
**Depends on:** 06-realtime-sse-and-monitor, 07-async-jobs-and-scheduler, 08-object-storage-and-excel-io
**Related ADRs:** ADR-0001, ADR-0002

## Problem Statement

所有核心业务与运维功能完备后，若缺少生产级结构化日志、全链路性能追踪、异常聚合告警、滚动发版优雅停机、安全数据库迁移编排、自动化端到端回归测试以及规范化业务模块脚手架，系统仍无法达到生产上线标准——滚动发布可能腰斩正在执行的 **Export Job** 或数据库事务，线上慢 SQL 难以定位，新业务模块研发也会出现大量手工复制粘贴与漏接权限/审计的风险。

## Solution

补齐最后一层生产工程与运维交付能力：集成 Pino 结构化日志、OpenTelemetry 全链路追踪（HTTP / PostgreSQL 慢 SQL / Redis 耗时）与 Sentry 前后端异常告警（含 SourceMap 自动上传）；实现按序排空的 `SIGTERM`/`SIGINT` 优雅停机与发版前独立数据库迁移入口；提供基于 Plop CLI 的现代业务模块代码生成器；建立覆盖核心闭环的 Playwright E2E 回归测试套件；交付基于 `turbo prune` 的双服务多阶段 Dockerfile、生产自动 HTTPS Caddy 配置与包含 OpenAPI 零漂移校验的完整 GitHub Actions CI/CD 流水线。

## User Stories

1. 作为后端运维人员，我希望每个 API 请求自动产出 JSON 格式的结构化日志，包含 `requestId`、`userId`、可选 `impersonatedBy`、方法路径、状态码与耗时，并自动脱敏密码与认证头，以便直接对接日志平台检索排障。
2. 作为性能工程师，我希望通过 OpenTelemetry 标准协议自动采集 HTTP 请求链路、Drizzle/PostgreSQL 慢 SQL 与 Redis 耗时并导出至外部可观测性后端（如 Grafana Tempo / Prometheus），且未配置采集端点时零报错静默关闭，以便定位线上瓶颈而不影响本地开发。
3. 作为研发人员，我希望线上前后端未捕获异常自动上报至 Sentry，并在构建期上传前后端 SourceMap 以还原可读源码堆栈，以便第一时间发现并修复生产故障。
4. 作为发布工程师，我希望滚动发版向 `apps/api` 容器发送 `SIGTERM` 或 `SIGINT` 时，服务按序停止接收新 HTTP 连接、通知并优雅关闭所有活跃 SSE 流、等待正在执行的 BullMQ Worker 任务排空完成、最后关闭 PostgreSQL 连接池与 Redis 连接并以退出码 `0` 退出，以便零中断发布且不腰斩进行中的事务与导出任务。
5. 作为发布工程师，我希望数据库迁移由独立命令在发版前置步骤中单次执行，绝不在 `apps/api` 启动代码中自动跑迁移，以便多副本同时启动时不发生迁移锁竞争。
6. 作为业务开发者，我希望运行一条 Plop CLI 命令，输入新业务领域名与基础字段定义（或读取已有 Drizzle 表定义），即可在 10 分钟内一键生成符合项目分层与红线的后端模块骨架（Schema / Service 含 `buildDataScopeFilter` / Route 含 `requirePermission` 与 `auditLog`）、权限常量占位以及前端标准分页表格与弹窗表单，以便快速规范地扩展业务模块。
7. 作为质量保障人员，我希望有一套自动化 Playwright E2E 回归测试，经由同域入口真实走完“登录 → 部门/角色授权 → 列表筛选与 URL 还原 → Excel 导出 → 管理员强退弹窗与即时拦截”全流程，以便每次发布前都有端到端信心兜底。
8. 作为发布工程师，我希望 GitHub Actions 全量 CI 流水线自动按序执行格式校验、类型感知 Oxlint（含 `oxlint-tsgolint`）、OpenAPI 零漂移检查、全仓 Typecheck、Testcontainers 真实库集成测试、Playwright E2E 与双服务多阶段容器镜像构建，以便任何破坏性改动在合入前就被拦截。
9. 作为部署运维人员，我希望 `apps/api` 与 `apps/admin` 分别拥有经由 `turbo prune` 裁剪后的最小化生产多阶段 Dockerfile 与支持自动签发 HTTPS 证书的生产 Caddy 配置（并预留多副本扩缩容时接入 PgBouncer 的连接池配置说明），以便通过 Docker Compose 或轻量容器编排即可稳定上线运行。

## Implementation Decisions

- **结构化日志、链路追踪与异常监控（`apps/api` & `apps/admin`）**：
  - 在 `apps/api` 接入 `hono-pino`（Pino）生成带唯一 `requestId` 与当前 `AuthzContext`（`userId`、`impersonatedBy`）的 JSON 日志，统一复用 Spec 05 的敏感字段脱敏列表配置 Pino `redact` 规则；响应头回传 `X-Request-Id` 便于前后端报错串联排查。
  - 引入 `@opentelemetry/sdk-node` 与 `@hono/otel` 及 PG/ioredis 自动插桩，通过标准 `OTEL_EXPORTER_OTLP_ENDPOINT` 环境变量按需启用导出，默认记录并标记慢 SQL 阈值。
  - 在 `apps/api` 与 `apps/admin` 按需接入 Sentry SDK，在 CI 构建阶段配置 SourceMap 上传与 Release 版本关联（未配置 DSN 时自动无副作用跳过）。
- **优雅停机与独立迁移治理（`apps/api` & `@workspace/db`）**：
  - 编写统一的生命周期管理器挂载于 `apps/api` 入口：捕获 `SIGTERM`/`SIGINT` 后设置健康检查为 draining 状态（配合探针摘流）→ 停止接收新 HTTP 连接 → 广播并关闭活跃 SSE 流（Spec 06）→ 调用 BullMQ Worker 排空关闭（Spec 07/08）→ 关闭 Drizzle `pg.Pool` 与全部 ioredis 连接 → 正常退出（超时保底强制退出并输出诊断日志）。
  - 在 `@workspace/db` 提供独立的生产迁移可执行入口（基于 `drizzle-kit migrate` 或轻量迁移运行器），严格禁止应用进程启动时自动执行迁移；在部署文档与 CI 模板中将其固化为发布前独立步骤。
- **现代代码生成器（Plop CLI）**：
  - 在仓库根目录集成 Plop 模板，交互式收集领域名、模块分组、权限前缀与核心字段（含是否启用 **Data Scope**），自动生成符合 `route` / `service` / `schema` 垂直切片规范的后端代码（默认接入 `requirePermission`、`auditLog`、`buildDataScopeFilter`）、`@workspace/shared` 权限常量占位以及 `apps/admin` 标准分页列表（URL Search Params + `DataTable` + `<Can>`）与弹窗表单。
- **Playwright E2E 与 CI/CD 容器交付**：
  - 建立 Playwright E2E 测试套件，以完整同域入口（开发 Vite `:3000` 或生产编排 `docker-compose.prod.yml` Caddy → `apps/admin` + `apps/api` + PG 17 + Redis 7 + RustFS）运行核心端到端主流程，验证页面渲染、鉴权拦截、数据隔离、导入导出与强退弹窗。
  - 使用 `turbo prune --scope=@workspace/api --docker` 与 `turbo prune --scope=@workspace/admin --docker` 编写双服务多阶段生产 Dockerfile（非 root 用户运行、精简运行时镜像、内置健康检查），配套生产 Caddy 自动 HTTPS 模板。
  - 编写 GitHub Actions 工作流：强制按序执行 `format:check` → `lint`（含 `oxlint-tsgolint`）→ OpenAPI 零漂移校验（`openapi:sync` 后检验生成目录无未提交 diff）→ `typecheck` → Testcontainers 集成测试 → Playwright E2E → Docker 镜像构建验证。

## Testing Decisions

- **测试原则**：以真实进程信号、真实容器镜像与真实浏览器驱动作为验证接缝，确保生产运维行为（优雅停机、迁移隔离、零漂移 CI、脚手架生成可编译通过）经过自动化实测而非停留在文档假设。
- **测试接缝与覆盖模块**：
  - 优雅停机测试：启动 `apps/api` 进程并触发一个运行中的 BullMQ 任务与一个活跃 SSE 连接，发送 `SIGTERM` 后验证活跃任务正常完成写入日志、SSE 收到关闭并断开、进程最终以退出码 `0` 退出。
  - Playwright E2E 回归套件（经由同域入口）：覆盖登录与登录失败提示、新建部门与角色并配置 Data Scope、普通用户登录验证跨部门隔离、列表筛选刷新还原、触发 Excel 导出、管理员强退在线用户后浏览器立即弹出下线提示并拦截后续请求。
  - 脚手架生成验证：使用 Plop 生成一个示例业务模块后，执行 `openapi:sync`、`lint` 与 `typecheck` 验证生成代码开箱即全绿。
  - 容器构建验证：验证双服务 Dockerfile 可成功完成多阶段构建并正常通过健康检查。

## Out of Scope

- 不包含 Kubernetes Helm Chart、Istio 服务网格或微服务拆分（双容器 + Docker Compose / 轻量编排已满足目标承载规模）。
- 不包含自建独立的 Prometheus / Grafana / Tempo / Sentry 监控服务端集群部署（仅输出标准 OTLP / Sentry 协议对接外部基础设施）。
- 不包含多租户 SaaS 能力（归属 Spec 10）。

## Further Notes

- 生产环境若水平扩容至多副本或 Serverless 形态导致数据库连接数吃紧，直接在 PostgreSQL 前挂载 PgBouncer 即可（单租户应用层 Drizzle Data Scope 过滤器无状态，天然兼容 Transaction Pooling）。
- 契约零漂移检查在 CI 中作为阻断门禁执行，杜绝后端改字段却忘记重新生成 `@workspace/api-client`。
