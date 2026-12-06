# 02: 实现双层 Audit Log 中间件与核心实体 Diff、日志查询 API 及后台「日志管理」UI

**What to build:** 在 `apps/api` 落地异步且不中断主业务的 `auditLog(action)` 写审计中间件与核心实体（**User**、**Role**、**Department**、**System Config**）脱敏 `before / after` Diff 采集，实现 `GET /api/logs/audit`、`GET /api/logs/audit/{id}` 与 `GET /api/logs/login` 只读查询接口，并在 `apps/admin` 交付「操作日志」（含 `impersonated_by` 标识与 `before / after` Diff 抽屉）与「登录日志」管理页。

**Blocked by:** 01-audit-log-schema-permissions-and-field-crypto

**Status:** resolved

- [x] 在 `apps/api/src/middlewares/audit.ts` 与 `runtime.ts` 实现 `auditLog(action)` 中间件与请求级审计上下文（支持 `setAuditDiff({ before, after })`），自动记录操作者 `user_id`、`impersonated_by`、`session_id`、`action`、`method`、`path`、`duration_ms`、`status_code`、脱敏后请求/Diff `payload` 与来源 IP，并确保审计写库异常不中断主业务响应且输出高优先级错误日志
- [x] 为所有状态变更路由（Users 含 `impersonate`、Sessions `stop-impersonating`、Roles、Departments、Dictionaries、System Configs、Notices）挂载 `auditLog`，并在核心实体（**User**、**Role**、**Department**、**System Config**）写服务层注入脱敏后的 `{ before, after }` 快照
- [x] 在 `apps/api/src/modules/logs/` 实现受 `log:audit:list` / `log:login:list` 保护的分页检索与详情 OpenAPI 路由（支持按时间范围、操作人、动作编码、状态码/结果、仅看模拟登录与关键字筛选），同步 OpenAPI 产物并在 `apps/api/src/audit-logs.integration.test.ts` 用真实 Testcontainers 验证写操作自动审计、脱敏 Diff、零明文密码落库、模拟登录写入 `impersonated_by`、模拟 **Super Admin** 返回 `403` 及缺权 `403`
- [x] 在 `apps/admin` 注册静态菜单组「日志管理」（`/logs/audit` 与 `/logs/login`），基于 `DataTable` + URL Search Params 交付操作日志与登录日志只读页面及审计 Diff 详情抽屉（清晰高亮 `impersonated_by` 与 `before / after` 字段差异），并同步更新 `rbac-ui.test.tsx`

**Resolution note:** 已实现双层 `auditLog` 中间件与核心实体脱敏 `before/after` Diff（含敏感 `configKey`/`configValue` 脱敏）、全部写路由审计挂载、`/api/logs/audit`・`/api/logs/audit/{id}`・`/api/logs/login` 只读查询接口与 OpenAPI 同步，以及后台「日志管理」操作日志（含 Diff 侧边抽屉与模拟代操作高亮）与登录日志页；后端 Testcontainers 集成测试与前端单测全部通过。
