# 03: 实现系统参数后端（Redis 缓存与内置保护）与管理页

**What to build:** 交付 **System Config** 全局参数 OpenAPI 管理接口与 Redis `config:key:{key}` 缓存失效机制，保护内置系统参数禁止删除，并落地 `/system/configs` 管理页面。

**Blocked by:** 01-dict-config-notice-schema-seed-and-permissions

**Status:** resolved

- [x] 在 `apps/api/src/modules/configs/` 实现参数分页搜索、按 `key` 读取（走 Redis `config:key:{key}` 缓存）、新增、编辑（内置参数禁止修改 `configKey` 或降级 `isBuiltin`）、删除（内置参数拒绝返回 `409`）与手动刷新缓存接口，全部受 `system:config:*` 权限守卫保护
- [x] 同步 OpenAPI 产物并在 `apps/api/src/configs.integration.test.ts` 用真实 Testcontainers PG 17 + Redis 7 验证 CRUD、重复 `key` 冲突、内置保护、缓存命中与更新即时失效以及缺权 `403`
- [x] 交付 `/system/configs` 管理页（`DataTable` + URL 状态同步、新增/编辑弹窗、内置标识与删除禁用、`ConfirmDialog`、刷新缓存）

**Resolution note:** Implemented `apps/api/src/modules/configs/` (Redis `config:key:{key}` caching, precision & dual-key invalidation, `SCAN`+`DEL` refresh, built-in config `configKey`/downgrade/delete `409` guards), regenerated `@workspace/api-client` OpenAPI types, delivered `/system/configs` Admin page + `ConfigFormDialog` + menu entry, and verified with Testcontainers PG 17 + Redis 7 integration tests (2/2) and Admin unit tests (26/26).
