# 03: 搭建独立 Hono `apps/api` 与 OpenAPI 静态 SDK 自动生成流水线

**What to build:** 建立独立运行的 Hono 后端服务 `apps/api` 与静态生成的前端接口客户端 `@workspace/api-client`，使后端接口通过显式 Zod v4 OpenAPI 契约对外提供服务和在线交互式文档（Scalar），并在后端变更接口后通过 Turborepo 一键自动同步扁平的静态 TypeScript 客户端与前端编译校验，彻底避免跨包泛型退化与前后端契约漂移。

**Blocked by:** 02: 搭建本地开发基础设施与 `@workspace/shared` / `@workspace/db` 基座

**Status:** resolved

- [x] 初始化 `apps/api`（`@hono/node-server` + `@hono/zod-openapi` v1+ + 共享 Redis 客户端），启动时使用 Zod v4 强校验必需环境变量（数据库、Redis、对象存储、端口等），缺失时立即阻断启动并输出清晰诊断
- [x] 注册全局异常处理与 404 兜底中间件，确保请求校验失败与未捕获异常均返回符合 `@workspace/shared` 契约的统一错误 JSON
- [x] 实现 `/api/health` OpenAPI 路由（实时探活 PostgreSQL 与 Redis 状态）并挂载 Scalar 在线接口文档（`/reference`）与 OpenAPI 3.1 JSON 端点（`/doc`）
- [x] 提供离线导出 `openapi.json` 的独立脚本（无需监听端口即可产出契约文件）
- [x] 初始化 `@workspace/api-client`（`openapi-typescript` + `openapi-fetch` + `openapi-react-query`，默认携带同域凭证），并在 Turborepo 中编排 `openapi:export -> generate -> typecheck / build` 确定性任务依赖
- [x] 通过 Hono `app.request()` + Testcontainers 集成测试验证健康检查正常与异常响应、统一错误结构以及 `openapi:sync` 零漂移校验通过

## Comments

- Completed on `feat/01-foundation-and-openapi-pipeline`: implemented standalone `apps/api` (`parseEnv` Zod v4 validation, `createApp` with request ID + unified error/validation/404 handling, `/api/health`, `/doc` OpenAPI 3.1, `/reference` Scalar UI, offline `openapi:export`) and `@workspace/api-client` (`openapi-typescript` + `openapi-fetch` + `openapi-react-query`), wired Turborepo `openapi:export -> generate -> typecheck/build`, verified 6/6 real Testcontainers integration tests and `pnpm openapi:sync && pnpm check` green.
