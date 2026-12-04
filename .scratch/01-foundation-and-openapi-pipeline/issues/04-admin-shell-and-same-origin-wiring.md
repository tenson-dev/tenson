# 04: 新建 `apps/admin` 纯 UI 壳并打通 Caddy `:8080` 同域联通

**What to build:** 新建简体中文 TanStack Start 管理后台 `apps/admin`（复用 `@workspace/ui` 且严格零接触数据库与服务端密钥），经由 Caddy `:8080` 同域入口完成端到端联通：打开后台首页即可通过生成的 `@workspace/api-client` 展示后端健康检查结果，并可在同域路径下访问 Scalar 在线接口文档。

**Blocked by:** 03: 搭建独立 Hono `apps/api` 与 OpenAPI 静态 SDK 自动生成流水线

**Status:** resolved

- [x] 新建 `apps/admin`（TanStack Start + TanStack Router + TanStack Query v5），配置简体中文（zh-CN）页面骨架、全局 Toast 通知以及基于 `date-fns` 的本地时区时间格式化工具
- [x] `apps/admin` 直接复用 `@workspace/ui` 样式与基础组件，且其依赖声明与生产构建产物中完全不包含 `@workspace/db`、`pg` 或 `ioredis`
- [x] 在 `apps/admin` 接入 `@workspace/api-client` 与 TanStack Query，首页通过同域请求调用 `/api/health` 并展示服务及依赖连通状态
- [x] 本地同时启动基础设施与前后端开发服务后，通过 `http://localhost:8080` 访问管理后台正常渲染并成功拿到 `/api/health` 响应，访问 `http://localhost:8080/reference` 正常打开 Scalar 在线调试文档
- [x] 根目录执行 `openapi:sync` 与全仓 `check`（格式校验 + 类型感知 Lint + 全仓 Typecheck）全部通过，且 `apps/web` 保持零改动

## Comments

- Completed on `feat/01-foundation-and-openapi-pipeline`: created standalone `apps/admin` (TanStack Start + TanStack Query v5 + zh-CN shell + `sonner` Toaster + `date-fns` local timezone utilities + `@workspace/ui` reuse + `@workspace/api-client` `/api/health` dashboard). Verified zero server/DB leaks in `apps/admin/dist`, verified live Caddy same-origin proxying (`/` 200, `/api/health` 200 ok with PG 2ms & Redis 2ms, `/reference` 200 Scalar; verified via `CADDY_PORT=18080` since local `:8080` was occupied on this host while preserving `:8080` as compose default), and confirmed `apps/web` untouched.
