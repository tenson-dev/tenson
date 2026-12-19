# 01: 结构化请求日志（Pino）与 OpenTelemetry 全链路追踪（含慢 SQL 标记）

**What to build:** 后端运维与性能工程师在 API 处理请求及后台进程运行时，能够获得统一 JSON 格式的结构化日志与标准 OpenTelemetry 全链路追踪：每条请求日志自动关联唯一 `requestId`、当前 **User**、可选 **Impersonation** 操作人、方法路径、状态码与耗时，响应头回传 `X-Request-Id` 便于前后端报错串联，且密码、`Authorization`、`Cookie` 与其他敏感字段自动脱敏不落明文；配置 `OTEL_EXPORTER_OTLP_ENDPOINT` 后自动采集 HTTP、PostgreSQL（含可配置慢 SQL 阈值标记）与 Redis 链路并导出，未配置时零报错静默关闭，不影响本地开发。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 后端接入基于 Pino 的 HTTP 请求日志中间件，每次请求自动输出 JSON 结构化日志，包含 `requestId`、`userId`、可选 `impersonatedBy`、HTTP 方法、请求路径、状态码与耗时，并在响应头回传 `X-Request-Id`
- [x] 复用既有共享敏感字段脱敏目录配置 Pino `redact` 规则，确保密码、令牌、`Authorization`、`Cookie`、加密密钥与手机号等敏感字段在结构化日志中永不明文出现
- [x] API 服务与独立后台 Worker 进程的启动、运行与错误日志统一收口至结构化 logger，避免散落的纯文本控制台输出
- [x] 引入 OpenTelemetry Node SDK 与 HTTP / PostgreSQL / Redis 自动插桩能力，通过 `OTEL_EXPORTER_OTLP_ENDPOINT` 按需启用 OTLP 导出；未配置采集端点时零报错、无后台连接噪音地静默跳过
- [x] 支持通过环境变量配置慢 SQL 阈值，超出阈值的数据库查询在 OpenTelemetry Span 中打标并输出携带 `requestId` / 链路标识的结构化告警日志（不泄露明文敏感参数）
- [x] 当 OpenTelemetry 链路追踪处于激活状态时，Pino 结构化日志自动注入当前 `traceId` 与 `spanId`，实现日志与链路双向关联
- [x] 新增环境配置项纳入按角色环境解析器校验并同步更新环境变量示例文件；新增共享跨包依赖统一声明在 workspace catalog
- [x] 编写单元测试与集成测试，验证响应头 `X-Request-Id` 与脱敏 JSON 日志字段、未配置 OTLP 时零报错启动，以及使用内存 Span Exporter 真实捕获 HTTP → PostgreSQL（含慢 SQL 标记）→ Redis 完整链路；全仓格式、类型感知 Lint、Typecheck 与受影响工作区测试通过

## Comments

- **Milestone 01 Verification (2026-12-08):**
  - Formatted `apps/api/src/observability.integration.test.ts` and updated legacy `console.error` spies in `apps/api/src/audit-logs.integration.test.ts` and `apps/api/src/lib/redis-cache.test.ts` to assert structured `logger.error` calls.
  - Verified `.env.example` (`LOG_LEVEL`, `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `SLOW_SQL_THRESHOLD_MS`, `SYNC_EXPORT_MAX_ROWS`) and `apps/api/package.json` dependency hygiene (no `"latest"` versions, shared packages in `catalog:`).
  - Passed all gates: `pnpm format:check` (562 files), `pnpm lint` (435 files, 0 warnings/errors), `pnpm typecheck` (11/11 tasks + `e2e/tsconfig.json`), `pnpm openapi:check`, `pnpm --filter @tenson/admin exec vitest run src/lib/architecture-boundary.test.ts` (6/6), `pnpm --filter @tenson/shared test` (7 files, 25/25), `pnpm --filter @tenson/db test` (4 files, 17/17), and `pnpm --filter @tenson/api test` (36 files, 108/108 including `observability.integration.test.ts`, `lib/observability.test.ts`, and `env.test.ts`).
