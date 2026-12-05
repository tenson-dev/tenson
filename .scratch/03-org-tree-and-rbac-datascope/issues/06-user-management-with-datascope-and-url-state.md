# 06: 端到端交付“用户管理”（左部门树筛选、读写 Data Scope 隔离与 URL 筛选还原）

**What to build:** 端到端交付后台最核心的“用户管理”模块，作为全系统读写一体 **Data Scope** 与防提权护栏的标杆业务：支持左部门树 + 右分页列表筛选（刷新浏览器完整还原筛选态）、新增用户必选唯一归属 **Department**、编辑调岗、重置密码、多 **Role** 分配与账号启停（停用即联动 Better Auth 毫秒级强退）。

**Blocked by:** 04: 端到端交付“部门管理”（`ltree` 防环原子移动与子树权限缓存失效）, 05: 端到端交付“角色管理”（权限树勾选、五级 Data Scope 与防提权校验）

**Status:** resolved

- [x] 在 `apps/api` 交付 **User** 全量 OpenAPI 路由与服务（按部门子树/关键词/状态分页列表、详情、新增必选唯一 **Department** 与初始密码、编辑含调岗、重置密码、启用/停用、分配多 **Role**），同步更新 `@workspace/api-client`
- [x] 列表、单条详情、编辑、重置密码、启停与角色分配**全部强制应用 `buildDataScopeFilter` 与防提权校验**：普通管理员无法按 ID 读写超出自身 **Data Scope** 的用户，无法操作 **Super Admin**，也无法授予超出自身范围的角色
- [x] 停用/启用操作在服务端内部联动 Better Auth 原生 `banUser`/`unbanUser`（停用即刻吊销全部活跃 **Session**）；调岗或变更角色后精准失效目标用户的 Redis **Authorization Snapshot**
- [x] 在 `apps/admin` 交付“左部门树筛选（自动包含子部门）+ 右侧通用 `DataTable`”的用户管理页面与新增/编辑/分配角色/重置密码弹窗，列表分页、选中部门与关键词筛选完整持久化在 URL Search Params 中（刷新浏览器与分享链接原样还原）
- [x] 通过 Testcontainers 真实 PostgreSQL 17 + Redis 7 集成测试验证：跨部门读写越权拦截、多角色并集数据可见性、停用即时 `403`、调岗/改角色无需重登即时生效，以及全仓 `openapi:sync` 与 `check` 全绿通过

**Resolution note:** 已交付 `apps/api/src/modules/users/{schema,service,route}.ts`（覆盖列表/详情/新增/编辑调岗/启停强退/重置密码/模拟登录，全链路强制应用 `buildDataScopeFilter` 与防提权校验并同步 `@workspace/api-client`），交付 `apps/admin/src/routes/_dashboard/system/users.tsx`（左部门树 + 右 `DataTable` + 全量 URL Search Params 状态还原），Testcontainers 集成测试与全仓检验全部通过。
