# 04: 本人活跃 Session 列表与远程踢出

**What to build:** 在个人中心新增「登录设备」标签页，让已登录 **User** 查看自己名下全部活跃 **Session**（标注当前设备、IP 地址、可读浏览器/操作系统摘要、登录时间与过期时间），并支持在二次确认后踢出单条非当前 **Session** 或一键「退出其他全部设备」，即时失效目标 **Session** 并推送 SSE 下线通知。

**Blocked by:** 01: 个人中心入口、只读身份视图与基本资料编辑

**Status:** resolved

- [x] 新增 `GET /api/me/sessions`、`DELETE /api/me/sessions/{sessionId}` 与 `POST /api/me/sessions/revoke-others` 接口并同步 OpenAPI 3.1 静态 SDK。
- [x] `GET /api/me/sessions` 仅返回当前 **User** 的未过期非 **Impersonation** 活跃 **Session**，按时间倒序排列并准确标记 `isCurrent`，包含 IP 与可读设备/浏览器摘要。
- [x] 单条吊销与一键退出其他设备均校验 **Session** 归属（跨 **User** 返回 `404` 避免探测）、禁止通过该端点吊销当前 **Session**（返回 `400`），并受 **Impersonation** 写拦截保护（返回 `403`）。
- [x] 吊销操作底层复用既有会话治理服务，实现数据库与 Redis 双重零窗口失效、SSE 实时下线推送以及 **Audit Log** 记录。
- [x] 前端「登录设备」标签页清晰区分「当前设备」与「其他设备」，提供单条踢出与「退出其他全部设备」确认弹窗，当前设备禁止自踢；**Impersonation** 期间禁用全部踢出操作。
- [x] 补齐 `ApiTestHarness` 集成测试与前端组件交互守卫单测。

## Comments

- 已通过 [Session 集成测试](../../../apps/api/tests/integration/sessions/account-center.test.ts)、[前端交互守卫单测](../../../apps/admin/tests/components/account/security.test.tsx) 与 [双浏览器回归](../../../e2e/account-center.spec.ts)，核对 Session 归属、当前设备保护、Redis 失效与 SSE 下线通知。
