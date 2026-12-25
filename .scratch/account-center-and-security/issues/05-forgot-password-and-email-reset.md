# 05: 登录页忘记密码与一次性邮件重置闭环

**What to build:** 补齐未登录态的账号找回闭环：在登录页增加「忘记密码？」入口并配套申请页与重置页；后端将 Better Auth 密码重置发信回调接入既有 `MailNotificationAdapter`（支持 Resend / SMTP 与未配置时的结构化日志降级），对外提供契约化的申请与重置接口，严格防范账号枚举与 Host Header 注入，并在密码重置成功后自动吊销该 **User** 全部既有 **Session**。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Better Auth 密码重置发信接入既有 `MailNotificationAdapter`，重置链接绝对地址严格由服务端配置域名生成，未配置外部邮件通道时优雅降级为脱敏结构化日志而不报错。
- [x] 对外暴露契约化的忘记密码申请与重置密码接口并同步 OpenAPI 3.1 静态 SDK；申请接口接入 IP 限流与可选 CAPTCHA 校验。
- [x] 忘记密码申请接口对不存在的邮箱或已禁用（`banned = true`）的 **User** 静默不发信，但始终返回一致的 `200` 成功响应以防止账号枚举。
- [x] 重置密码校验一次性有时效限制的重置凭证与共享密码强度规则，消费一次或过期后凭证立即失效，重置成功后自动吊销该 **User** 全部活跃 **Session** 并记录脱敏 **Audit Log**。
- [x] 登录页增加「忘记密码？」入口，前端提供独立的「忘记密码申请页」与「重置密码页」（含 CAPTCHA 集成与无效/过期链接友好错误引导）。
- [x] 通过向 `ApiTestHarness` 注入 `MailNotificationAdapter` 捕获器完成集成测试，验证邮件触发、降级日志、反枚举响应、限流与 CAPTCHA、一次性凭证消费防重放及全量 **Session** 失效。

## Comments

- 已通过 [密码找回集成测试](../../../apps/api/tests/integration/sessions/password-recovery.test.ts) 与 [测试收件箱浏览器回归](../../../e2e/account-center.spec.ts)，覆盖一致响应、脱敏审计、限流与 CAPTCHA、一次性链接、旧密码和旧 Session 失效。
