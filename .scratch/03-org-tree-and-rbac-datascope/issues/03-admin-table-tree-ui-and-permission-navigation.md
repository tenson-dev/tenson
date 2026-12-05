# 03: 交付前端通用后台组件基座、动态过滤静态菜单、`<Can>` 与 `Cmd+K` 导航

**What to build:** 为 `apps/admin` 与 `@workspace/ui` 补齐企业中后台核心体验基础设施：通用的虚拟滚动分页表格、部门树选择器、按 **Authorization Snapshot** 动态过滤的静态侧边栏菜单、无权路由自动跳转 `/403`、按钮级 `<Can>` 强类型守卫以及 `Cmd + K` 全局有权菜单快捷检索。

**Blocked by:** 01: 建立组织树/RBAC 表结构、幂等 Seed 与 Redis Authorization Snapshot 守卫

**Status:** resolved

- [x] 在 `@workspace/ui` 封装通用 `DataTable`（基于 `@tanstack/react-table` + `@tanstack/react-virtual`，支持列显隐、固定列、多选批量操作、万行虚拟滚动及分页/筛选/排序双向绑定 URL Search Params）与树形部门选择器 `DeptTreeSelect`
- [x] 在 `apps/admin` 接入 `/api/authz/me`（TanStack Query 缓存键绑定当前登录 **User** ID，切换账号自动重拉）
- [x] 维护带 `requiredPermission` 的静态侧边栏菜单配置树并按当前用户权限递归过滤渲染（自动隐藏无权叶子与空父目录），保留 TanStack Router 完整类型安全与 Tree-shaking
- [x] 实现受保护路由的 `beforeLoad` 权限校验（无权跳转专属 `/403` 无权页面）、`<Can permission="..." />` / `useHasPermission` 强类型按钮守卫与基于 `cmdk` 的 `Cmd + K` 全局有权菜单快捷搜索
- [x] 补充前端组件与路由守卫测试，验证菜单递归过滤、`<Can>` 显隐、无权直访跳 `/403` 及 URL Search Params 状态还原

**Resolution note:** 已在 `@workspace/ui` 交付 `DataTable`、`DeptTreeSelect` 与 `ModalDialog`；在 `apps/admin` 交付 `AuthzProvider`/`useHasPermission`、静态侧边栏菜单递归过滤、`/403` 无权页、`<Can>` 守卫、`cmdk` `Cmd+K` 全局菜单检索及 URL Search Params 工具，17 项前端单测与生产产物隔离校验全绿。
