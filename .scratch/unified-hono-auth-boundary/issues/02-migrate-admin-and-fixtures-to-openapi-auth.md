# 02: 切换 `apps/admin` 与测试夹具至 OpenAPI 认证接口并移除前端认证客户端

**What to build:** 让后台前端 `apps/admin` 及全仓测试夹具彻底告别 Better Auth 前端客户端，全部认证交互统一经由 `@workspace/api-client` 消费 OpenAPI 契约与统一错误模型，同时在静态边界守卫上彻底禁止 `apps/admin` 引入任何 `@workspace/auth` 或 `better-auth` 依赖。

**Blocked by:** 01: 扩建 OpenAPI 登录/登出端点与 Hono CAPTCHA、限流及来源校验中间件

**Status:** ready-for-agent

- [ ] `apps/admin` 登录页切换为经 `@workspace/api-client` 调用 `POST /api/auth/sign-in`（开启 Turnstile 时透传 `x-captcha-response` 请求头），直接消费统一 `ApiError` 状态码与错误消息，移除 Better Auth 专属错误码分支，保持重定向目标安全校验、查询缓存清理与 Turnstile 失败重置行为不变
- [ ] `apps/admin` 仪表盘退出登录动作切换为经 `@workspace/api-client` 调用 `POST /api/auth/sign-out`，成功后清理查询缓存并跳转至登录页
- [ ] 删除 `apps/admin` 中的 Better Auth 客户端封装，从 `apps/admin` 包清单移除 `@workspace/auth` 依赖并同步更新 `pnpm-lock.yaml`
- [ ] 收紧 `apps/admin` 架构边界测试：断言 `apps/admin` 包清单、源码与生产构建产物中彻底不存在任何 `@workspace/auth` 或 `better-auth`（含 `better-auth/client`、`better-auth/react` 等全部子路径）引用
- [ ] 将 `ApiTestHarness` 内部 `signIn()` 助手与 Playwright E2E 夹具的登录入口切换为 `POST /api/auth/sign-in`
- [ ] 验证 `apps/admin` 单元测试与生产构建、全量后端集成测试、Playwright 核心登录/登出浏览器 E2E 回归以及 `pnpm check`、`pnpm openapi:check` 全部通过
