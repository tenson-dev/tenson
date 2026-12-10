# 03: 移除 `/api/auth/*` 通配挂载、收口 `packages/auth` 至 `apps/api` 并精简容器构建

**What to build:** 完成认证边界的最终收口：彻底移除外部 `/api/auth/*` 通配路由挂载与全部黑名单补丁，使未显式挂载的 Better Auth 原生路径自然返回 `404`；将 Better Auth 服务端引擎与可信代理 IP 工具收回 `apps/api` 并移除多余的 `packages/auth` 工作区及容器构建步骤，消除双套限流/人机插件与冗余 `react` 依赖。

**Blocked by:** 02: 切换 `apps/admin` 与测试夹具至 OpenAPI 认证接口并移除前端认证客户端

**Status:** ready-for-agent

- [ ] 从 `apps/api` 彻底移除 `/api/auth/*` 通配挂载（`auth.handler`）与所有外部路径黑名单拦截中间件及 Better Auth 外部路径屏蔽钩子
- [ ] 在 Better Auth 服务端配置中关闭内置 `rateLimit` 并移除 `captcha()` 插件（统一由 Hono 限流与 Hono CAPTCHA 中间件承接），保持 Redis `secondaryStorage`（`ba:` 前缀、禁用 `cookieCache`、`storeSessionInDatabase: true`）零窗口 **Session** 机制不变
- [ ] 将 Better Auth 服务端工厂、Redis 二级存储适配器、密码哈希辅助能力与可信代理 CIDR / 客户端 IP 提取工具迁入 `apps/api` 内部模块，维持“仅 `sessions` 模块访问 `schema.session.token` 与调用 `auth.api.*`”的模块边界，并保留原有代理 IP 单元测试覆盖
- [ ] 删除整个 `packages/auth` 工作区（含 `./server`、`./client`、`react` 运行时依赖与独立构建脚本），更新 `apps/api` 依赖清单、`pnpm-workspace.yaml` catalog（清理不再跨包共享的条目）与 `pnpm-lock.yaml`，并在架构边界守卫中增加 `packages/auth` 不存在的断言
- [ ] 更新 `apps/api` 与 `apps/admin` 生产 Docker 镜像构建定义，移除所有构建与拷贝 `packages/auth` 产物及依赖的步骤
- [ ] 更新 `apps/api` 认证集成测试：断言所有未挂载的 Better Auth 原生路径（含 `/api/auth/admin/*` 及大小写/斜杠变体、`/api/auth/sign-in/username`、`/api/auth/sign-in/email`、`/api/auth/sign-up/email`、`/api/auth/update-user`、`/api/auth/change-password`、`/api/auth/list-sessions`、`/api/auth/revoke-session`、`/api/auth/get-session`、`/api/auth/is-username-available`）均自然返回 `404 NOT_FOUND`，并验证封禁零窗口吊销、单条/全部 **Session** 强退与 **Impersonation**（含操作人封禁阻断）零退化
- [ ] 全仓 `pnpm check`、`pnpm openapi:check` 与全量 `apps/api` / `apps/admin` 测试全部通过
