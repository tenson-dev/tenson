# 02: 实现数据字典后端（Redis 缓存与精准失效）、前端复用组件与管理页

**What to build:** 交付 **Dictionary** 与 **Dictionary Item** 全链路管理接口（含 Redis `dict:type:{code}` 按键缓存、写变更精准失效、手动刷新与受限删除），封装前端 `useDict(code)`、`<DictTag/>`、`<DictSelect/>` 复用组件并落地 `/system/dictionaries` 管理页面，同时将用户/角色/部门页面的状态标签切换为字典驱动。

**Blocked by:** 01-dict-config-notice-schema-seed-and-permissions

**Status:** resolved

- [x] 在 `apps/api/src/modules/dictionaries/` 实现字典类型与字典项 OpenAPI 路由及服务：只读 `GET /api/dictionaries/by-code/{code}`（任意已登录 **User** 可读，走 Redis `dict:type:{code}` 缓存），以及受 `system:dict:*` 权限守卫保护的 CRUD、含子项禁止删除（`409`）、唯一冲突（`409`）、默认项事务互斥与手动刷新缓存（`SCAN` + `DEL`）
- [x] 同步 OpenAPI 产物至 `@workspace/api-client`，并在 `apps/api/src/dictionaries.integration.test.ts` 用真实 Testcontainers PG 17 + Redis 7 验证 CRUD、冲突拦截、含子项删除拒绝、Redis 缓存命中/精准失效与缺权 `403`
- [x] 在 `@workspace/ui` 封装语义标签组件并在 `apps/admin` 封装 `useDict(code)`、`<DictTag/>`、`<DictSelect/>` 及前端组件测试（覆盖有效值、缺失值回退与加载态）
- [x] 交付 `/system/dictionaries` 管理页（左字典类型列表 + 右字典项管理、弹窗表单、`ConfirmDialog`、手动刷新缓存），并将部门/角色/用户页面状态展示切换为 `<DictTag/>` 字典驱动

**Resolution note:** Implemented `apps/api/src/modules/dictionaries/` (Redis `dict:type:{code}` caching, precision invalidation, `SCAN`+`DEL` refresh, transactional default-item mutual exclusion, non-empty deletion `409` guard), `packages/ui/src/components/dict-badge.tsx`, `apps/admin` `useDict`/`<DictTag/>`/`<DictSelect/>`, `/system/dictionaries` management page, and switched Departments/Roles/Users status UI to dictionary-driven tags/filters; verified with Testcontainers PG 17 + Redis 7 integration tests (2/2) and Admin component/boundary tests (26/26).
