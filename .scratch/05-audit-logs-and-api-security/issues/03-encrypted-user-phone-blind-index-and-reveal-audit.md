# 03: 实现用户手机号 AES-256-GCM 加密落盘、盲索引精确检索、掩码展示与审计明文查看

**What to build:** 将票 01 的字段加解密与盲索引能力端到端接入 **User** 管理链路：手机号加密落盘且支持按完整手机号精确搜索、列表/详情默认掩码返回，并新增受专用 **Permission** 与 **Data Scope** 双重保护且强制写 **Audit Log** 的明文查看接口与前端交互。

**Blocked by:** 01-audit-log-schema-permissions-and-field-crypto, 02-audit-log-middleware-diff-and-logs-ui

**Status:** resolved

- [x] 扩展 `apps/api/src/modules/users/` 创建与更新接口支持可选 `phone` 字段：校验并规范化后通过 `@workspace/db` 字段密钥环写入 `phone_encrypted` 与 `phone_hash`，确保数据库与 **Audit Log** Diff 均不出现明文手机号；列表与详情 `UserItem` 仅返回掩码 `phoneMasked`（如 `138****8888`）
- [x] 扩展 `GET /api/users` 支持通过完整手机号精确检索（计算 `computeBlindIndex(phone)` 命中 `user.phone_hash` 索引），且严格叠加五级 **Data Scope** 行级过滤
- [x] 新增 `GET /api/users/{id}/phone` 路由：受 `PERMISSIONS.SYSTEM_USER_VIEW_PHONE` 与目标用户 **Data Scope** 双重守卫保护，强制挂载 `auditLog("system:user:view-phone")`，返回解密明文并自动留痕审计
- [x] 同步 OpenAPI 产物，在 `apps/api/src/users.integration.test.ts`（或专用集成测试）用真实 PG 17 + Redis 7 验证落盘无明文、盲索引精确查询、默认掩码响应、无权返回 `403` 及有权查看明文并写入 **Audit Log**；同步更新 `apps/admin` 用户表单、表格掩码展示与按权明文查看弹窗

**Resolution note:** 已将 `fieldCryptoKeyRing` 接入 API Runtime 与 `users` 模块：支持可选 `phone` 加密落盘与 `phone_hash` 盲索引精确检索（同时支持 `phone` 参数及在 `keyword` 输入完整手机号且严格叠加五级 Data Scope）、默认仅返回 `phoneMasked`、新增受 `system:user:view-phone` 与 Data Scope 保护且强制写审计的 `GET /api/users/{id}/phone` 接口，并更新用户管理表单、掩码列与明文查看弹窗；PG 17 + Redis 7 集成测试与前端测试全部通过。
