# 03: 自助修改密码与同步吊销其他活跃 Session

**What to build:** 为已登录 **User** 提供「修改密码」安全设置能力：用户输入当前密码与符合强度要求的新密码即可完成凭据更新（底层委托 Better Auth 校验旧密码与哈希写入），默认勾选「同时退出其他设备」并在改密后立即吊销该 **User** 除当前 **Session** 外的全部活跃 **Session**，通过 SSE 实时通道通知其他端下线，同时记录严格脱敏的 **Audit Log**。

**Blocked by:** 01: 个人中心入口、只读身份视图与基本资料编辑

**Status:** resolved

- [x] 新增 `POST /api/me/password` 接口，接入敏感级限流、**Impersonation** 拦截（返回 `403`）与统一共享 Zod 密码强度校验（含新旧密码不可相同校验），并同步更新 OpenAPI 3.1 静态 SDK。
- [x] 服务端通过 Better Auth 原生改密能力校验当前密码并更新凭据，旧密码错误时返回清晰错误提示。
- [x] 当 `revokeOtherSessions` 为 `true`（默认）时，经由既有会话治理服务吊销该 **User** 除当前 `sessionId` 外的全部活跃 **Session**（数据库与 Redis 零缓存窗口立即失效），并通过 SSE 推送强退事件；为 `false` 时保留其他 **Session**。
- [x] 改密操作自动记录 **Audit Log**，且请求体与审计详情中的密码字段被彻底脱敏。
- [x] 前端「修改密码」标签页实现当前密码、新密码、确认密码与「同时退出其他设备」开关，并在 **Impersonation** 期间保持只读禁用态。
- [x] 补齐 `ApiTestHarness` 集成测试（旧密码校验、弱密码拦截、其他 **Session** 零窗口吊销与 SSE 通知、当前 **Session** 保持可用、`revokeOtherSessions=false`、审计脱敏与 **Impersonation** 拦截）以及关键前端表单校验单测。

## Comments

- 已通过 [改密集成测试](../../../apps/api/tests/integration/sessions/account-center.test.ts) 与 [前端表单测试](../../../apps/admin/tests/components/account/security.test.tsx)。默认改密与其他 Session 吊销同事务提交，保留当前 Session，吊销失败时回滚密码更新。
