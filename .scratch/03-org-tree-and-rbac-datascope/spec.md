# Spec 03: 组织架构树、动态 RBAC 与五级 Data Scope 核心

**Status:** ready-for-agent
**Depends on:** 02-auth-and-session-governance
**Related ADRs:** ADR-0003, ADR-0004, ADR-0005, ADR-0006

## Problem Statement

仅完成登录认证后，所有已登录 **User** 仍处于平权状态，系统无法表达企业的无限级组织架构、无法按岗位动态配置功能 **Permission**，也无法在读写数据时按“全部/自定义部门/本部门/本部门及以下/仅本人”隔离业务记录。同时，若采用传统逗号拼接祖先字段或运行时动态拼 SQL 字符串，既存在查询性能与注入风险，又极易在多角色并集、无角色兜底、部门拖拽成环和越权提权上埋下严重安全漏洞。

## Solution

构建整个平台最核心的授权平面（AuthZ）与组织架构内核：在 PostgreSQL 中使用原生 `ltree` 与 GiST 索引实现无限级 **Department** 树及防循环引用的单语句原子子树移动；基于代码真相源构建动态 **Role** 与 **Permission** 绑定模型；在 Redis 中维护独立于 **Session** 的 **Authorization Snapshot** 并实现角色/部门变更时的精准即时失效（不踢用户下线）；通过类型安全的 Drizzle `buildDataScopeFilter` 在读写两端强制实施五级 **Data Scope**（多角色 OR 并集 + 无角色 Fail-Closed 拒绝 + 防提权护栏）；在 `apps/admin` 交付通用 `DataTable`、`DeptTreeSelect`、动态过滤侧边栏、`Cmd+K` 全局菜单检索、`<Can>` 按钮守卫以及部门、角色、用户三大核心管理模块，并以真实 PostgreSQL 17 + Redis 7 的 Testcontainers 集成测试锁死全部安全边界。

## User Stories

1. 作为 **Super Admin**，我希望通过幂等种子脚本初始化根 **Department**、初始 **Super Admin** 账号与全量代码定义的 **Permission** 目录，以便新环境首次启动即可安全登录并开展配置。
2. 作为系统管理员，我希望以树形结构查看、搜索、新增、编辑和排序企业 **Department**，以便完整映射公司多级组织架构。
3. 作为系统管理员，我希望调整某个 **Department** 的上级部门时，系统自动拦截“移动到自身或自身后代节点下”的循环引用操作，并以原子事务同步更新该节点及全部后代节点的组织路径，以便组织重构安全且数据永不损坏。
4. 作为系统管理员，我希望在尝试删除仍包含子 **Department** 或关联 **User** 的 **Department** 时收到明确的业务拒绝提示，以便避免孤儿数据与意外级联破坏。
5. 作为系统管理员，我希望创建、编辑、启停和删除 **Role**，为其勾选树形 **Permission** 码并配置五级 **Data Scope**（`ALL`、`CUSTOM`、`DEPT`、`DEPT_AND_CHILD`、`SELF`；选 `CUSTOM` 时可多选目标 **Department**），以便灵活组合不同岗位的数据与功能权限。
6. 作为系统管理员，我希望在尝试删除已分配给 **User** 的 **Role** 或修改/删除内置 `super_admin` 角色时被系统拒绝，以便保护权限体系稳定性。
7. 作为系统管理员，我希望在“用户管理”页面左侧按 **Department** 树筛选（支持自动包含子部门）、右侧按关键词/状态搜索分页查看 **User**，并完成新增 **User**（必选唯一归属 **Department**）、编辑、重置密码、启用/停用（联动即时强退）、分配多 **Role** 等操作，以便高效维护后台人员。
8. 作为普通 **User**，当我同时拥有多个 **Role**（例如一个 `CUSTOM` 角色和一个 `SELF` 角色）时，系统应按权限码并集放行功能、按各角色 **Data Scope** 的逻辑并集（OR）过滤可见与可操作记录，以便多兼职岗位权限不互相覆盖冲突。
9. 作为未分配任何有效 **Role**（或仅分配了已停用 **Role**）的 **User**，我在访问受 **Data Scope** 保护的接口时必须严格看到 0 条记录且无法修改任何记录（Fail-Closed），以便杜绝默认放行导致的数据泄露。
10. 作为非 **Super Admin** 的部门管理员，我尝试按 ID 读取、编辑、停用或删除超出自身 **Data Scope** 的 **User** 时必须被服务端拒绝，以便防止通过枚举 ID 水平越权。
11. 作为非 **Super Admin** 的管理员，我尝试为他人授予超出自身已持有范围的 **Permission**、或尝试修改/停用/删除/模拟登录 **Super Admin** 时必须被服务端拒绝，以便防止垂直越权提权。
12. 作为系统管理员，当我修改了某 **Role** 的 **Permission** 或 **Data Scope**、调整了 **User** 的所属 **Department** 或角色分配、或移动了 **Department** 树节点后，受影响 **User** 无需重新登录，其下一次 API 请求即按最新权限生效且前端刷新后菜单与按钮显隐同步一致，以便权限调整即时生效且不打断在线会话。
13. 作为后台 **User**，我希望侧边栏菜单自动隐藏无权访问的节点、直接访问无权路由时被拦截跳转至 403 无权页面、无权操作按钮自动隐藏，并可通过 `Cmd + K` 在我有权的菜单间快速跳转，以便获得干净高效的操作体验。
14. 作为后台 **User**，我希望在用户列表页切换分页、选中 **Department**、输入搜索词并排序后刷新浏览器或分享链接，页面完整还原当前筛选态，以便日常协作排查不丢上下文。

## Implementation Decisions

- **领域数据模型（`@workspace/db`，遵守 ADR-0003、ADR-0004、ADR-0005）**：
  - 新增 `data_scope_enum` 枚举（`ALL`、`CUSTOM`、`DEPT`、`DEPT_AND_CHILD`、`SELF`）。
  - 新增 `sys_departments`（`id BIGINT IDENTITY`、`parent_id` 自引用、`name`、`path LTREE NOT NULL` + GiST 索引、`sort_order`、`status`、`created_at`、`updated_at`）。
  - 为 `user.dept_id` 补齐指向 `sys_departments(id)` 的外键约束，并补充业务标准列 `created_by TEXT`（指向 `user(id)`）使 **User** 表本身也纳入统一 **Data Scope** 管理。
  - 新增 `sys_roles`（`id BIGINT IDENTITY`、`code UNIQUE`、`name`、`data_scope`、`status`、`created_at`、`updated_at`）、`sys_permissions`（`id BIGINT IDENTITY`、`parent_id`、`code UNIQUE`、`name`、`type IN ('DIR','MENU','ACTION')`、`route_key`、`icon`、`sort_order`）以及三张联合主键关联表：`sys_user_roles`（`user_id TEXT`, `role_id BIGINT`）、`sys_role_permissions`、`sys_role_departments`（仅 `CUSTOM` 范围使用）。
  - 编写幂等 `seed` 脚本：创建根 **Department**、内置 `super_admin` 角色与初始 **Super Admin** 账号，并将 `@workspace/shared` 中定义的全部 **Permission** 常量同步写入 `sys_permissions`（代码为唯一真相源，无运行时菜单 CRUD）。
- **部门树 `ltree` 原子事务**：
  - 部门路径格式为点分数字主键（如 `1.10.102`）。新增子节点在事务中先插入获取自增 ID 再写入合法 `path`。
  - 调整上级部门事务：锁定相关节点，校验目标父节点不存在于当前节点的子树中（通过 `ltree` `<@` 判定防循环引用）；使用单条 PostgreSQL `subpath` 拼接语句原子更新当前节点及全部后代节点 `path`；事务提交后收集整个受影响子树内所有 **User** ID 并精准清理其 Redis **Authorization Snapshot**。
  - 删除部门前校验无子部门且无关联 **User**（且禁止删除根部门），否则返回业务冲突错误。
- **Redis Authorization Snapshot 与守卫链路**：
  - 独立于 Better Auth Session，在 Redis 中以 `authz:user:{userId}` 存储轻量 **Authorization Snapshot**（`deptId`、`deptPath`、`isSuperAdmin`、`permissions`、`dataScopes`）。
  - 扩展第 1 层 `authMiddleware` 装配完整 `AuthzContext`；新增第 2 层声明式中间件 `requirePermission(required, mode = 'ALL' | 'ANY')`（**Super Admin** 直通，否则校验权限码集合，无权返回 `403 Forbidden`）。
  - 精准失效策略：修改角色权限/范围/状态 → 失效该角色全部关联用户 Key；修改用户角色或部门 → 失效该用户 Key；移动部门树 → 失效受影响子树下所有用户 Key。所有失效均只删权限快照，不破坏用户登录 **Session**。
  - 提供 `GET /api/authz/me` 接口返回当前 **User** 的有效权限码列表、部门摘要与数据范围摘要。
- **五级 Data Scope 过滤器与防提权不变量（遵守 ADR-0004、ADR-0006）**：
  - 在 `@workspace/db` 封装类型安全的 `buildDataScopeFilter(cols, authz)`：若 `isSuperAdmin` 或任意有效角色为 `ALL` 则返回无额外过滤条件；否则按多角色汇总 `DEPT`（当前 `deptId`）、`CUSTOM`（`customDeptIds`）、`DEPT_AND_CHILD`（`ltree <@` 子查询命中 GiST 索引）、`SELF`（`createdBy = userId`）并以 `OR` 组合；若有效条件为空（无角色或全被停用），强制返回恒假条件 `1 = 0`（Fail-Closed）。
  - 所有带 `dept_id` 与 `created_by` 的资源（首期以用户管理为标杆，后续全部业务表遵循统一 Repository 约定），其**列表查询、单条详情、编辑、删除与状态变更**均强制拼入 `buildDataScopeFilter`，越权操作统一拒绝。
  - 异常兜底：若极少数异常记录出现 `deptId` 为空，则 `DEPT` 与 `DEPT_AND_CHILD` 分支不生成放行条件，按 Fail-Closed 兜底。
  - 防提权规则：非 **Super Admin** 不可操作 **Super Admin** 账号或内置 `super_admin` 角色；分配角色或编辑角色权限时校验目标权限码与数据范围不得越出操作者自身权限集合。
  - 所有用户封禁/解封/重置密码操作通过 `apps/api` 业务路由经 `requirePermission` + DataScope 校验后，在服务端内部调用 Better Auth 能力完成（如封禁同步吊销其全部活跃 **Session**）。
- **后台通用组件与三大管理页面（`@workspace/ui` & `apps/admin`）**：
  - 在 `@workspace/ui` 封装基于 `@tanstack/react-table` + `@tanstack/react-virtual` 的通用 `DataTable`（支持列显隐、固定列、多选、万行虚拟滚动、分页/筛选/排序绑定 URL Search Params）与 `DeptTreeSelect` 树形选择器。
  - 在 `apps/admin` 维护带 `requiredPermission` 的静态侧边栏菜单配置树，结合 `['authz', session.user.id]` TanStack Query 缓存实现侧边栏递归过滤、路由 `beforeLoad` 权限拦截（无权跳 `/403`）、`<Can permission="..." />` / `useHasPermission` 按钮守卫以及基于 `cmdk` 的 `Cmd + K` 全局菜单快捷搜索。
  - 交付三大核心页面：部门管理（树形表格 + 新增/编辑/调整上级/删除）、角色管理（分页表格 + 权限树勾选 + 五级 Data Scope 与自定义部门树配置）、用户管理（左部门树筛选 + 右侧表格 CRUD、启停封禁、重置密码与角色分配），全部遵循 URL Search Params 筛选态持久化。

## Testing Decisions

- **测试原则**：绝不 Mock PostgreSQL 或 Redis 测试安全边界，所有授权、Data Scope 与树移动不变量必须针对真实数据库查询结果与 HTTP 响应行为进行端到端验证。
- **测试接缝与覆盖模块**：
  - 后端真实库集成测试（Hono `app.request()` + Testcontainers PostgreSQL 17 含 `ltree` + Redis 7）——作为全项目最高优先级的回归门禁：
    - 五级 **Data Scope** 全覆盖：`ALL`、`CUSTOM`、`DEPT`、`DEPT_AND_CHILD`（验证跨多层子树命中与兄弟部门隔离）、`SELF`。
    - 多角色并集组合（如 `CUSTOM + SELF`、`DEPT + CUSTOM`）与无角色 / 角色已停用时的 Fail-Closed（严格返回 0 行）。
    - 读写一致性：普通管理员按 ID 查看、修改或停用跨部门 **User** 均被拦截；非 **Super Admin** 提权授权或操作 **Super Admin** 均被拦截。
    - `ltree` 部门树移动：合法跨分支移动后所有后代 `path` 原子更新且 `DEPT_AND_CHILD` 查询立即反映新归属；移动至自身或子节点下被拒绝并保持原树不变；删除含子部门或关联用户的部门被拒绝。
    - 权限快照即时生效：修改角色权限或移动部门后，用户携原 Session 立即按新权限放行或返回 `403`，且不会被误踢下线。
    - 幂等 `seed` 重复执行不产生重复数据也不覆盖已有自定义角色绑定。
  - 前端组件与路由行为测试：验证静态菜单树递归过滤、`<Can>` 显隐、无权路由重定向 `/403`，以及列表页 URL Search Params 序列化与还原。

## Out of Scope

- 不包含在线“菜单管理”增删改查页面（遵守 ADR-0005）。
- 不包含 **User** 手机号字段加密与操作 **Audit Log** 记录（归属 Spec 05）。
- 不包含在线 **Session** 列表监控面板与强退实时弹窗（归属 Spec 06）。
- 不包含多租户 `organization_id` 与 PostgreSQL RLS（归属 Spec 10）。

## Further Notes

- 研发红线：后续任何修改 `buildDataScopeFilter`、`authMiddleware` 或部门树移动逻辑的变更，必须通过真实 PostgreSQL + Redis 的 Testcontainers 集成测试套件方可合并。
- 从本 Spec 起，所有新增业务模块必须严格按 `route`（HTTP 协议与 Schema 绑定）与 `service`（纯输入 + `AuthzContext` + `buildDataScopeFilter`）分离，保持领域层可测且为未来多租户演进提供单一收口点。
