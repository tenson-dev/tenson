# Spec 01: 工程底座、本地基础设施与 OpenAPI 契约闭环

**Status:** ready-for-agent
**Depends on:** None
**Related ADRs:** ADR-0001, ADR-0002

## Problem Statement

当前仓库仅包含面向公开站点的 `apps/web` 与基础组件包 `@workspace/ui`，缺少面向企业中后台的独立后端服务、管理端应用、共享契约层、数据库基础设施与自动化类型生成链路。若直接开始业务开发，团队会面临跨包依赖版本漂移（尤其是 Zod 与 TypeScript）、跨站 Cookie 与 CORS 调试摩擦、前后端 API 契约失步，以及后端异步事务漏写 `await` 等高危隐患。

## Solution

在保留既有 `apps/web` 作为独立应用并统一对齐至新工作区工具链的前提下，搭建完整、强约束的 Monorepo 工程底座：引入全仓 pnpm catalog 版本锁、Oxlint（含 `oxlint-tsgolint` 类型感知规则）+ Oxfmt + Lefthook 代码质量防线、一键本地开发基础设施（PostgreSQL 17、Redis 7、RustFS + 自动建桶；并通过 Compose 官方三文件模式与生产 Caddy 编排解耦）、独立 Hono 后端 `apps/api` 与全新 TanStack Start 管理后台 `apps/admin`，并贯通“后端 OpenAPI 导出 → 静态前端 SDK 生成 → 前端同域调用健康检查与 Scalar 在线文档”的端到端自动化契约流水线。

## User Stories

1. 作为开发者，我希望通过一条命令一键启动本地 PostgreSQL 17、Redis 7 与 RustFS（含自动初始化 Bucket），并直接访问 `http://localhost:3000`（由 Vite 自动同源代理 `/api`）开展开发，而生产环境则通过独立的生产 Compose 与 Caddy 反代上线，以便本地零端口冲突且生产安全隔离。
2. 作为开发者，我希望 PostgreSQL 容器首次启动时自动启用 `ltree` 与 `pg_trgm` 扩展，以便后续 **Department** 树与模糊检索开箱即用。
3. 作为开发者，我希望通过统一同域入口访问管理端页面、后端 API 与在线接口文档，以便本地开发和生产环境都不存在跨站 Cookie 拦截与 CORS 预检问题。
4. 作为开发者，我希望新建的 `apps/admin`（`admin`）与既有 `apps/web`（`web`）保持独立应用边界，同时两者共享同一套工作区工具链、依赖版本目录与 `@workspace/ui` 组件基座，以便统一维护。
5. 作为开发者，我希望所有新增内部工作区包统一采用 `@workspace/*` 命名空间并直接复用 `@workspace/ui`，以便整个仓库的包依赖风格一致且零重复造组件。
6. 作为开发者，我希望通过 pnpm catalog 统一锁定 TypeScript、Zod v4、Hono、Drizzle ORM、ioredis、React 与 TanStack Query 等跨包敏感依赖版本，以便杜绝 Monorepo 多版本并存导致的泛型深度报错。
7. 作为开发者，我希望提交代码时由 Lefthook 仅对暂存文件执行毫秒级 Oxlint 语法修复与 Oxfmt 格式化，推送与 CI 时再执行全量格式校验、类型感知 Lint 与全仓 Typecheck，以便兼顾本地提交手感与远程质量门禁。
8. 作为开发者，我希望后端代码中若出现未 `await` 的 Promise 或误用 Promise，类型感知 Lint 能在本地检查与 CI 中立即报错阻断，以便提前拦截数据库事务与缓存失效静默失败。
9. 作为开发者，我希望后端服务在启动时使用 Zod 强校验全部必需环境变量（数据库、Redis、对象存储、认证密钥与端口配置），以便配置缺失时快速失败而非在运行期暴露隐蔽故障。
10. 作为开发者，我希望访问在线接口文档页面（Scalar UI）即可直观浏览并调试当前后端暴露的所有 OpenAPI 3.1 接口，以便前后端协作无需手写维护外部文档。
11. 作为开发者，我希望后端修改接口入参或响应结构后，通过 Turborepo 任务编排自动导出 OpenAPI 规范并重新生成扁平的 `@workspace/api-client` 静态类型 SDK，以便前端编译器第一时间发现契约变更且保持毫秒级 IDE 补全速度。
12. 作为开发者，我希望在架构边界上确保 `apps/admin` 永远无法依赖 `@workspace/db` 或任何服务端私钥/数据库连接，以便从工程机制上杜绝服务端代码打入浏览器产物。
13. 作为后台操作者，我希望 `apps/admin` 提供简体中文界面的基础布局骨架、全局 Toast 反馈与基于浏览器本地时区的日期时间格式化能力，以便后续业务页面开箱即用。

## Implementation Decisions

- **工作区与包划分**：应用层采用无前缀短名（`apps/web` 为 `web`、本地端口 `:3002`；`apps/admin` 为 `admin`、本地端口 `:3000`；`apps/api` 为 `api`、本地端口 `:3001`），共享包统一使用 `@workspace/*` 前缀（`@workspace/ui`、`@workspace/shared`、`@workspace/db`、`@workspace/api-client`、`@workspace/tsconfig`）。保留现有 `apps/web` 对齐至 `pnpm catalog`、`@workspace/tsconfig`、Oxlint/Oxfmt 与同源 `/api` 开发代理；新增 `apps/admin`（TanStack Start + TanStack Router + TanStack Query v5，简体中文 zh-CN，`date-fns` 本地时区格式化）、`apps/api`（独立 Hono + `@hono/node-server` + `@hono/zod-openapi` v1+）、`@workspace/shared`（零框架依赖契约包：权限常量占位、Data Scope 枚举、通用分页/排序/统一错误响应 Zod v4 Schema）、`@workspace/db`（Drizzle ORM + `pg.Pool` + PostgreSQL `ltree` 自定义列类型与连接健康检查）、`@workspace/api-client`（`openapi-typescript` + `openapi-fetch` + `openapi-react-query` 封装，默认开启 `credentials: 'include'`），并复用扩充 `@workspace/ui`（保留 Tailwind v4 + `shadcn` + `@ui-sdk/react` + `@hugeicons/react` 基座）。
- **依赖版本治理**：在根工作区配置中启用 `catalog` 统一管理跨包核心依赖，全仓统一使用 **Zod v4**（匹配现有 `@workspace/ui` 与 `@hono/zod-openapi` v1+）；精确锁定 Oxfmt 版本（去除 `^`）以避免 0.x 版本升级引发全仓无关 diff；所有共享 tsconfig 基线收口至工作区 `tooling` 配置包。
- **代码质量与钩子分层**：在根目录引入 Oxlint（启用 `oxlint-tsgolint` 类型感知模式，强制开启 `no-floating-promises`、`no-misused-promises`、`await-thenable` 与 `consistent-type-imports`）、Oxfmt（统一覆盖 TS/TSX/CSS/JSON/YAML/Markdown 及 Import / `package.json` / Tailwind v4 类名排序）与 Lefthook（`pre-commit` 仅跑暂存区纯语法 Lint 与格式化；`pre-push` 跑全量格式校验、类型感知 Lint 与 Typecheck）。移除全仓原有的 ESLint/Prettier 配置，在 Oxlint/Oxfmt 忽略列表中排除所有生成产物目录（路由树、OpenAPI 生成文件、Drizzle 迁移目录）。
- **开发/生产分离的 Docker Compose 与同域路由**：采用 Docker Compose 官方三文件结构——`docker-compose.yml` 仅定义无宿主机端口的核心存储底座（PostgreSQL 17 自动开启 `ltree` 与 `pg_trgm`、Redis 7 AOF + 密码、RustFS + 自动建私有 Bucket）；`docker-compose.override.yml` 在本地开发自动生效，仅将存储端口绑定 `127.0.0.1`（`:5432`、`:6379`、`:9000/:9001`），前端直接访问 `http://localhost:3000` 由 Vite 内置 `server.proxy`（保留原始 `Host` 与 `X-Forwarded-*` 头）同源转发 `/api`、`/doc`、`/reference` 至 `:3001`；`docker-compose.prod.yml` 显式组合生产应用容器与 Caddy 2（`docker/caddy/Caddyfile.prod`，自动 HTTPS + SSE 关闭缓冲）并跳过 override 文件，保证生产存储不暴露任何宿主机端口。注意确保环境模板文件不被忽略规则误排。
- **OpenAPI 契约流水线（遵守 ADR-0001、ADR-0002）**：`apps/api` 提供无须启动 HTTP 端口即可离线导出 `openapi.json` 的导出脚本，并暴露健康检查接口（返回服务状态及 DB/Redis 连通性）与 Scalar 在线文档路由；Turborepo 将 `openapi:export` → `@workspace/api-client#generate` → `typecheck` / `build` 串成确定性 DAG，确保后端契约变动自动刷新前端 SDK 并触发编译校验。
- **统一响应与错误契约**：在 `@workspace/shared` 明确标准分页请求/响应结构、统一业务错误码与错误体（`code`、`message`、`details`、`requestId`），`apps/api` 注册全局异常处理与 404 兜底中间件，确保校验错误与未捕获异常均返回结构一致的 JSON。

## Testing Decisions

- **测试原则**：只验证外部可观测行为（HTTP 状态码与响应结构、CLI 校验退出码、生成的 OpenAPI 契约与类型检查结果、真实数据库与缓存连通性），不测试内部私有实现细节。
- **测试接缝与覆盖模块**：
  - 后端集成测试接缝：通过 Hono `app.request()` 搭配 Testcontainers（真实 PostgreSQL 17 含 `ltree` + Redis 7）验证健康检查接口、环境变量校验失败行为、全局错误格式与 `ltree` 自定义列类型读写。
  - 契约与工具链验证：验证 `openapi:sync` 产物与导出源一致（零漂移）、全仓 `format:check` / `lint` / `typecheck` 通过，以及在后端引入未 `await` 的 Promise 时 `lint` 能稳定拦截。
  - 同域联通验收：本地直接访问 `http://localhost:3000` 渲染管理端页面并经 Vite 同源代理调用 `/api/health` 与 `/reference` Scalar 文档，同时通过 `docker compose config` 与 `pnpm prod:config` 分别校验开发/生产 Compose 编排与生产 Caddyfile 语法。
- **先例**：本 Spec 为项目首个模块，将确立 Vitest + Testcontainers 的基础测试夹具与全仓检验脚本作为后续所有 Spec 的测试先例。

## Out of Scope

- 不包含用户登录、Better Auth 接入与会话校验（归属 Spec 02）。
- 不包含 **Department**、**Role**、**Permission**、**User** 业务表与 CRUD 页面（归属 Spec 03）。
- 不包含 `i18next` 多语言切换与深色/多主题换肤系统。
- 不包含 `apps/web` 的具体前台业务页面开发（本 Spec 仅将其对齐至统一工作区工具链与端口规范）。

## Further Notes

- 严禁在 `apps/api` 启动流程中自动运行数据库迁移，所有迁移脚本必须保持独立显式调用（为后续多副本零停机发布铺路）。
- 本 Spec 确立的“架构边界红线（`apps/admin` 零接触 `@workspace/db`）”与“契约零漂移红线”将贯穿 Spec 02–10 全部开发周期。
