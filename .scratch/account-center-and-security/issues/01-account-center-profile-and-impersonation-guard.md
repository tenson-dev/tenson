# 01: 个人中心入口、只读身份视图与基本资料编辑

**What to build:** 为所有已登录 **User** 提供无需额外 **Permission** 的个人中心入口与「基本资料」页面：**User** 可从顶部用户菜单进入个人中心，查看只读身份信息（登录 `username`、邮箱、所属 **Department** 名称、已分配 **Roles** 与账号创建时间），并自助修改显示 `name` 与手机号（经由字段级加密与盲索引存储，脱敏返回并自动记录 **Audit Log**）；同时在个人中心写接口层统一落地 **Impersonation** 只读防护，防止模拟期间篡改目标 **User** 资料。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 顶部用户菜单新增「个人中心」导航项，点击进入包含「基本资料 / 修改密码 / 登录设备」标签结构的工作区页面，且不依赖任何管理员 RBAC **Permission**。
- [x] `GET /api/me` 扩展返回个人中心所需的只读展示字段（所属 **Department** 名称、已分配 **Roles**、脱敏手机号、手机号绑定状态及创建时间），并同步更新 OpenAPI 3.1 静态 SDK。
- [x] `PATCH /api/me/profile` 仅允许更新白名单字段（`name` 与 `phone`），拒绝或忽略 `username`、邮箱、`deptId`、**Roles** 与封禁状态等受保护字段，且手机号采用 AES-256-GCM 加密与盲索引写入。
- [x] 修改基本资料自动记录脱敏 **Audit Log**，保存成功后前端立即刷新会话与用户菜单展示。
- [x] 当处于 **Impersonation** 状态时，后端 `PATCH /api/me/profile` 返回 `403 FORBIDDEN`，前端同步展示只读提示并禁用资料保存按钮。
- [x] 在 `ApiTestHarness`（真实 PostgreSQL 17 + Redis 7）中补齐集成测试，覆盖正常更新、手机号加密/脱敏/清空、受保护字段防篡改、**Audit Log** 落库与 **Impersonation** 拦截。

## Comments

- 已通过 [资料 API 集成测试](../../../apps/api/tests/integration/sessions/account-center.test.ts) 与 [浏览器回归](../../../e2e/account-center.spec.ts)，覆盖本人资料保存、手机号加密与脱敏审计，以及模拟登录只读。OpenAPI 静态 SDK 已同步。
