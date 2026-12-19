# 02: 前后端 Sentry 异常告警与 SourceMap 构建上传闭环

**What to build:** 研发与运维人员能够在线上 API、后台 Worker 或管理端浏览器/SSR 发生未捕获异常时，第一时间在 Sentry 看到已还原可读源码堆栈的聚合告警与脱敏上下文（`requestId`、当前 **User** 与可选 **Impersonation** 操作人）；在 CI 或生产构建时前后端均产出 SourceMap 并在配置凭证后自动上传并关联 Release 版本，未配置 DSN 或上传凭证时零副作用静默跳过，不阻塞本地开发与无密钥构建。

**Blocked by:** 01: 结构化请求日志（Pino）与 OpenTelemetry 全链路追踪（含慢 SQL 标记）

**Status:** resolved

- [x] 后端具备真实可部署的编译构建产物与配套 SourceMap 输出（保持现有类型检查与静态 OpenAPI 导出零退化），供生产运行与 Sentry 堆栈源码映射使用
- [x] 后端按需初始化 Sentry Node SDK，并与 01 的 OpenTelemetry 全局 `TracerProvider` 协同兼容（避免重复注册冲突）；未配置 `SENTRY_DSN` 时零副作用静默跳过
- [x] 后端全局错误处理与后台 **Scheduled Job** / **Export Job** 最终失败回调将未预期异常上报至 Sentry（预期业务 `4xx` 校验/权限错误按策略不产生告警噪音），事件附带 `requestId`、`userId`、可选 `impersonatedBy` 与 release 标签，并通过 `beforeSend` 复用共享敏感字段脱敏规则剥离凭证与 PII
- [x] 管理端按需接入 Sentry 浏览器端异常与路由错误捕获，在配置前端 DSN 与 release 时自动上报未捕获异常并脱敏敏感信息；未配置 DSN 时零副作用跳过，严格维持管理端零服务端依赖泄漏边界（ADR-0001）
- [x] 管理端构建管线支持生成隐藏 SourceMap 并在配置 Sentry 上传环境变量时自动上传并关联 Release，未配置上传凭证时无报错跳过且不向公开静态目录暴露明文源码映射
- [x] 新增 Sentry 相关环境变量纳入后端按角色环境解析器与环境变量示例文件，跨包共享依赖归入 workspace catalog 且构建插件仅归入 `devDependencies`
- [x] 编写单元测试与构建验证：确认未配置 DSN 时前后端零报错构建与启动；通过内存测试传输器验证异常携带脱敏上下文与标签上报，验证前后端构建均产出 SourceMap；全仓格式、类型感知 Lint、Typecheck 与受影响工作区测试（含架构边界守卫测试）通过

## Comments

- Workspace compilation & conditional exports: added `esbuild` (`catalog:`) build pipelines in `packages/{shared,db,auth}/scripts/build.mjs` and `apps/api/scripts/build.mjs` (preserving external lazy bootstrap `import("./server-main.js")` / `import("./worker-main.js")` so OTel ESM hooks remain ordered, and preserving `dist/openapi.json` via `turbo.json` `@tenson/api#build` outputs `["dist/**", "!dist/openapi.json"]`). Verified `node --conditions=production --enable-source-maps` resolution for `packages/db/dist/index.js`, `packages/auth/dist/server.js`, and `apps/api/dist/index.js`.
- Backend Sentry (`@sentry/node` v11.24.0): added `SENTRY_DSN`/`SENTRY_ENVIRONMENT`/`SENTRY_RELEASE`/`SENTRY_TRACES_SAMPLE_RATE` to `apps/api/src/env.ts` & `.env.example`, implemented `apps/api/src/lib/sentry.ts` with `enableOpenTelemetrySetup: false` (v11 non-competing OTel setup), `beforeSend` header/query/payload/frame-context redaction via `@tenson/shared`, and wired 5xx-only `app.onError`, `jobs/worker.ts` `isFinalFailure`, and `exports/worker.ts` `isFinalFailure`.
- Admin Sentry (`@sentry/react` v11.24.0) & hidden SourceMaps (`@sentry/vite-plugin` v11.24.0 in `devDependencies`): implemented `apps/admin/src/lib/sentry.ts`, wired `router.tsx` (`defaultOnCatch`, `defaultErrorComponent`, client init) and `routes/__root.tsx`, and configured `build.sourcemap: "hidden"` + conditional `sentryVitePlugin` (`sourcemaps.delete: true`) in `apps/admin/vite.config.ts`.
- Verification: `pnpm check`, `pnpm openapi:check`, `pnpm build` (zero `//# sourceMappingURL=` in `apps/admin/dist/client/*.js`), `pnpm --filter @tenson/shared test` (25/25), `pnpm --filter @tenson/db test` (17/17), `pnpm --filter @tenson/admin test` (111/111), and `pnpm --filter @tenson/api test` (111/111) all passed.
