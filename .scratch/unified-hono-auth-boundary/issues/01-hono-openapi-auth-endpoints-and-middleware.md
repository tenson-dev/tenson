# 01: 扩建 OpenAPI 登录/登出端点与 Hono CAPTCHA、限流及来源校验中间件

**What to build:** 在不中断现有前端与测试的前提下，通过 `apps/api` 对外提供 OpenAPI 3.1 契约化的登录与登出闭环：外部客户端可通过 `POST /api/auth/sign-in`（受 Hono 可信来源校验、按客户端 IP 限流与独立 Cloudflare Turnstile 人机验证保护）完成 **User** 登录、获取 `HttpOnly` **Session** Cookie 并完整落盘 **Login Log**，通过 `POST /api/auth/sign-out` 幂等吊销当前 **Session** 并清理 Cookie，且契约完整同步至 `@workspace/api-client`。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 在 `apps/api` 显式注册 OpenAPI 路由 `POST /api/auth/sign-in` 与 `POST /api/auth/sign-out`（优先于暂留的旧 `/api/auth/*` 兜底挂载匹配），保持既有 `GET /api/auth-config` 与 `GET /api/me` 行为不变，执行 `pnpm openapi:sync` 使 OpenAPI 3.1 产物与 `@workspace/api-client` 零漂移
- [ ] `POST /api/auth/sign-in` 严格校验 `{ username, password }` JSON 请求体（对 `username` 去除首尾空白、拒绝未知字段）及可选 `x-captcha-response` 请求头；通过内部会话治理服务调用 Better Auth 用户名登录原语并透传 `Set-Cookie` 响应头，成功返回标准化会话 DTO，失败统一映射为带 `requestId` 的 `DomainError`（凭证错误 `401 UNAUTHORIZED`、停用 **User** `403 FORBIDDEN`、校验失败 `400 BAD_REQUEST`）
- [ ] `POST /api/auth/sign-out` 通过内部会话治理服务调用 Better Auth 登出原语并透传清理 Cookie 的 `Set-Cookie` 响应头，返回 `{ signedOut: true }`；当请求未携带 Cookie 或对应 **Session** 已失效时仍幂等返回 `200` 并下发清理 Cookie 头
- [ ] 在 `apps/api` 抽离独立的 Hono 人机验证中间件（支持 Cloudflare Turnstile 服务端校验、可配置的测试覆写校验地址、透传客户端 IP 与 `AbortSignal` 超时控制；未配置密钥时跳过放行；配置保留的 ALTCHA 提供商时启动期快速失败），缺失或校验失败返回统一 `400 BAD_REQUEST`
- [ ] 在 Hono 既有的基于 Redis 的限流体系中新增按客户端 IP 隔离的登录限流档位（沿用既有窗口与阈值默认配置及测试覆写能力），超限返回统一 `429 RATE_LIMITED` 及标准 `RateLimit-*` / `Retry-After` 响应头且不跨 IP 误伤
- [ ] 为 `POST /api/auth/sign-in` 与 `POST /api/auth/sign-out` 启用基于服务端可信源配置（`trustedOrigins` / `APP_URL`）的跨站来源（Origin / CSRF）校验，阻断非法跨站来源发起的登录与登出请求
- [ ] 登录成功与登录失败（密码错误、用户不存在、**User** 被停用、CAPTCHA 校验失败）均准确写入不可篡改的 **Login Log**（含可信代理提取的真实 IP、User-Agent、提交的 `username`、精确匹配的 `userId` 与失败原因），且保持 **Impersonation** 创建会话不写入普通登录日志
- [ ] 通过 `ApiTestHarness`（真实 PostgreSQL 17 + Redis 7 Testcontainers）集成测试验证上述全部外部行为，同时保持既有全部集成测试与 `pnpm check`、`pnpm openapi:check` 全绿
