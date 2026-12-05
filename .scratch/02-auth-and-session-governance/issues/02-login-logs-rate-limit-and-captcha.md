# 02: 接入 Login Log 审计、认证防爆破限流与可选 CAPTCHA

**What to build:** 为登录认证链路补齐可追踪的 **Login Log** 落盘、基于 Redis 的防暴力破解限流与可配置人机验证（本地开发免配置自动跳过、生产支持 Turnstile），让安全管理员能准确追溯每一次登录成败并自动拦截撞库行为。

**Blocked by:** 01: 搭建双端隔离的 `@workspace/auth` 与登录/登出核心闭环

**Status:** resolved

- [x] 在 `@workspace/db` 新增 `sys_login_logs` 表迁移（记录用户名、可选 `user_id`、登录状态、失败原因、来源 IP、User-Agent 与发生时间）
- [x] 在 Better Auth 生命周期钩子中自动捕获成功会话创建与登录失败响应，准确提取反代后的真实客户端 IP 与 UA 并写入 **Login Log**
- [x] 启用 Better Auth 基于 Redis `secondaryStorage` 的内置 `rateLimit`，对登录等敏感认证路由按 IP 实施防爆破限流
- [x] 接入 `captcha()` 插件：环境变量未配置密钥时本地平滑跳过校验，配置 Turnstile 密钥时强制校验人机令牌（并保留切换内网自托管 ALTCHA 的配置位）
- [x] 通过 Hono `app.request()` + Testcontainers 集成测试验证：登录成功、密码错误、被停用用户尝试登录均准确写入 **Login Log** 且失败原因清晰；连续高频失败触发 `429 Too Many Requests`

**Resolution note:** 已新增 `sys_login_logs` 表及迁移 `0001_dear_deadpool.sql`，在 `@workspace/auth/server` 接入 `databaseHooks.session.create.after` + `hooks.after` 审计落库、防伪造可信代理 IP 解析、Redis `secondary-storage` 防爆破限流与可选 Turnstile CAPTCHA（预留 `altcha` 配置位）；单测与 Testcontainers 集成测试全部通过。
