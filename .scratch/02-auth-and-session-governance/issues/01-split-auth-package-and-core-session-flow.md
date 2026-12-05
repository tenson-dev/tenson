# 01: 搭建双端隔离的 `@workspace/auth` 与登录/登出核心闭环

**What to build:** 建立认证（AuthN）基础设施的物理双端隔离包 `@workspace/auth` 并在 `apps/api` 打通用户名/密码登录、登出与受保护接口校验，确保 **Session** 托管在 Redis 且零缓存窗口，客户端既无法自助注册、无法篡改 `deptId`、无法直调 Better Auth 管理员接口，也不会在前端构建产物中混入任何服务端敏感代码。

**Blocked by:** Spec 01 — 04: 新建 `apps/admin` 纯 UI 壳并打通 Caddy `:8080` 同域联通

**Status:** resolved

- [x] 新建 `@workspace/auth`，通过包 `exports` 严格拆分 `./server` 与 `./client`（无默认根导出），客户端仅以类型导入配合 `inferAdditionalFields` 推导扩展字段
- [x] 服务端配置 Better Auth 接入 Drizzle PostgreSQL 适配器与 ioredis `secondaryStorage`，**显式关闭 `cookieCache`**；启用 `username()` 与 `admin()` 插件；为 **User** 扩展 `deptId`（`input: false`），不新增与原生 `banned` 重复的自定义状态列；关闭公开自助注册
- [x] 在 `@workspace/db` 落地 Better Auth 标准认证基表迁移（`user`、`session`、`account`、`verification`），通过独立迁移脚本执行成功
- [x] `apps/api` 挂载 `/api/auth/*` 并显式阻断外部直接请求 `/api/auth/admin/*`；实现第 1 层 `authMiddleware` 进程内校验 **Session**，未登录返回 `401`，`banned === true` 返回 `403`，通过后写入基础认证上下文（`userId`、`sessionId`、`impersonatedBy`、`deptId`）
- [x] 通过 Hono `app.request()` + Testcontainers 集成测试验证：合法凭据登录与登出成功、公开注册被拒绝、外部直调 `/api/auth/admin/*` 被拒绝、请求夹带 `deptId` 无法篡改
- [x] 校验 `apps/admin` 生产构建产物不包含 `@workspace/auth/server`、`pg` 或 `ioredis` 任何代码

**Resolution note:** 已建立 `@workspace/auth`（严格 `./server` 与 `./client` 拆分）、Drizzle 迁移 `0000_chilly_betty_brant.sql`、`apps/api` Better Auth 挂载与 `/api/auth/admin/*` 双层阻断、`authMiddleware` + `GET /api/me` OpenAPI 路由及客户端类型同步，全部集成测试与 `apps/admin` 产物隔离验证通过。
