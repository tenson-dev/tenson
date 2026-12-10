# 07: 强化全仓去 Better Auth 架构守卫、同步文档站并完成 E2E 回归验收

**What to build:** 将全仓去 Better Auth 的架构不变量固化为自动化静态守卫，同步更新各层规范文档、运维注释与 `apps/web` 文档站，并通过全仓门禁与真实浏览器 Playwright E2E 回归验收，确保整个原生认证层替换彻底闭环且不发生依赖回流。

**Blocked by:** 04: 收口全仓 `sysUsers` / `sysSessions` 符号引用并移除旧表兼容别名, 05: 移除 Redis `ba:` 会话命名空间与缓存监控 `auth` 分类并同步 OpenAPI 契约, 06: 新增内置定时清理任务 `cleanup-expired-auth-records` 与默认种子调度

**Status:** ready-for-agent

- [ ] 扩展静态架构边界守卫测试，长期断言全仓所有工作区（`apps/*` 与 `packages/*`）的包清单与源码中不存在 `better-auth`、`@better-auth/core` 及 `@workspace/auth` 依赖与引用，且仅 `apps/api` 的 `sessions` 模块可访问 `sys_sessions.token_hash` 与 `sys_password_reset_tokens.token_hash`
- [ ] 同步更新 `apps/api`、`apps/admin`、`packages/db` 与架构边界规范文档、Caddy 反代注释以及仓库中英文 README，使模块职责、认证存储模型、环境变量（`AUTH_SECRET`）与 Node 24 基线说明与实际实现完全一致
- [ ] 同步更新 `apps/web` 文档站（首页与架构总览、认证与会话、部署指南、组织与 RBAC、存储与导出、系统监控以及技术栈/交互拓扑/终端展示组件），确保文档站测试与静态构建零错误通过
- [ ] 跑通全仓最终验收门禁：`pnpm openapi:check`、`pnpm check`、全仓单元与集成测试，以及 Playwright E2E 核心套件（覆盖登录/登出、个人中心改密与设备管理、Mailpit 密码找回、**Impersonation** 发起与退出恢复及缓存监控页回归）
