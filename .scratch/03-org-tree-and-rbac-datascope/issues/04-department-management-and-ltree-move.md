# 04: 端到端交付“部门管理”（`ltree` 防环原子移动与子树权限缓存失效）

**What to build:** 从数据库事务到前端树形页面端到端交付“部门管理”模块，支持管理员可视化维护无限级 **Department** 树，并重点保障“调整上级部门”时绝不形成循环引用、单语句原子更新整棵子树路径且立即刷新受影响用户的 **Authorization Snapshot**。

**Blocked by:** 02: 实现五级 `buildDataScopeFilter`、防提权校验与 Testcontainers 安全门禁, 03: 交付前端通用后台组件基座、动态过滤静态菜单、`<Can>` 与 `Cmd+K` 导航

**Status:** resolved

- [x] 在 `apps/api` 交付 **Department** 的 OpenAPI 路由与独立服务（列表树查询、新增、编辑、排序、调整上级部门与删除），全部受对应 **Permission** 守卫保护并同步更新 `@workspace/api-client`
- [x] 实现“调整上级部门”数据库事务：前置校验禁止移动到自身或自身任何后代节点下（防循环引用），使用单条 PostgreSQL `subpath` 拼接语句原子更新当前节点及全部后代节点 `path`，提交后精准清理整个受影响子树内所有 **User** 的 Redis 权限快照
- [x] 删除部门严格拒绝删除根部门、含子部门的节点以及仍关联 **User** 的部门
- [x] 在 `apps/admin` 交付“部门管理”树形表格页面与新增/编辑/调整上级弹窗（使用 `DeptTreeSelect` 与 `<Can>` 按钮守卫）
- [x] 通过 Testcontainers 真实 PostgreSQL 17 + Redis 7 集成测试验证：多层级跨分支移动后所有后代 `path` 正确且 `DEPT_AND_CHILD` 查询立即体现新子树归属、循环移动被拒且原树无损、存在子部门或关联用户时删除被拒

**Resolution note:** 已交付 `apps/api/src/modules/departments/{schema,service,route}.ts`（列表/新增/编辑/单语句 `ltree` 防环原子移动/删除保护 + 子树权限快照精准失效）并同步 `@workspace/api-client`，交付 `apps/admin/src/routes/_dashboard/system/departments.tsx` 树形表格与弹窗，Testcontainers 集成测试与前端校验全绿。
