# 05: 端到端交付“角色管理”（权限树勾选、五级 Data Scope 与防提权校验）

**What to build:** 端到端交付“角色管理”模块，使管理员可动态创建和配置 **Role**、勾选树形 **Permission** 目录并指定五级 **Data Scope**（含自定义 **Department** 多选），修改后关联用户无需重新登录即在下一次请求立即按新权限生效，同时严格拦截越权提权与篡改内置 `super_admin`。

**Blocked by:** 02: 实现五级 `buildDataScopeFilter`、防提权校验与 Testcontainers 安全门禁, 03: 交付前端通用后台组件基座、动态过滤静态菜单、`<Can>` 与 `Cmd+K` 导航

**Status:** resolved

- [x] 在 `apps/api` 交付 **Role** 的 OpenAPI 路由与服务（分页检索、详情、新增、编辑、启停、配置权限树、配置五级 **Data Scope** 与自定义部门列表、删除）及只读权限目录树接口，同步更新 `@workspace/api-client`
- [x] 强制执行领域保护与防提权规则：禁止修改/停用/删除内置 `super_admin` 角色；已绑定 **User** 的角色禁止删除；非 **Super Admin** 不可为角色授予超出自身权限集合的 **Permission**
- [x] 角色权限、**Data Scope**、自定义部门或启用状态发生任何变更时，精准失效该角色下所有关联用户的 Redis **Authorization Snapshot**（保持其登录 **Session** 不断开）
- [x] 在 `apps/admin` 交付“角色管理”分页页面及权限树勾选 + 五级 **Data Scope** / 自定义部门树配置弹窗或抽屉，列表筛选与分页绑定 URL Search Params
- [x] 通过 Testcontainers 真实 PostgreSQL 17 + Redis 7 集成测试验证：修改角色权限码后关联普通用户无需重登即按新权限放行或返回 `403`、非超管越权授权被拒、已分配用户的角色删除被拒

**Resolution note:** 已交付 `apps/api/src/modules/roles/{schema,service,route}.ts`（含 `GET /api/permissions` 及完整 Role CRUD、防提权/防篡改 `super_admin`/已绑定角色删保护与精准 `invalidateByRole`）并同步 `@workspace/api-client`，交付 `apps/admin/src/routes/_dashboard/system/roles.tsx`（含 `DataTable` URL 状态持久化、权限树勾选与五级 DataScope / `DeptTreeSelect` 多选配置），Testcontainers 与前端测试全部通过。
