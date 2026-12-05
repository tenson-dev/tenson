# 03: 实现账号封禁/强退零延迟生效与 Impersonation 服务端边界

**What to build:** 在 `apps/api` 建立管理类会话治理的统一服务端边界，把 Better Auth 原生账号封禁/解封、指定 **Session** 强退与 **Impersonation**（发起与退出）能力封装为仅供内部业务路由调用的受控服务，确保停用或踢人下线在下一次请求即毫秒级生效，并在模拟态准确透传操作者轨迹。

**Blocked by:** 01: 搭建双端隔离的 `@workspace/auth` 与登录/登出核心闭环

**Status:** resolved

- [x] 在 `apps/api` 封装服务端内部会话治理服务（封禁/解封 **User**、列出用户活跃 **Session**、吊销单个或全部 **Session**、发起与结束 **Impersonation**），供后续 Spec 03/05/06 业务路由经自研 **Permission** 守卫后调用
- [x] 暴露受认证保护的“退出当前 **Impersonation**”端点，允许处于模拟态的操作者一键恢复自身原 **Session**
- [x] 通过 Hono `app.request()` + Testcontainers 真实 PostgreSQL 17 + Redis 7 集成测试验证：封禁 **User** 或吊销指定 **Session** 后，该 **User** 携旧 Cookie 发起的下一次 API 请求立即返回 `401`/`403`（零缓存延迟窗口）
- [x] 集成测试验证：发起 **Impersonation** 后，请求上下文准确包含被模拟 `userId` 与真实操作者 `impersonatedBy`；调用退出模拟后 `impersonatedBy` 清空并恢复原操作者身份

**Resolution note:** 已在 `apps/api/src/modules/sessions/service.ts` 封装受控内部会话治理服务，在 `apps/api/src/modules/sessions/route.ts` 暴露受认证保护的 OpenAPI 端点 `POST /api/sessions/stop-impersonating` 并同步 `@workspace/api-client` 类型；全部 Testcontainers 零延迟封禁/强退与 Impersonation 集成测试通过。
