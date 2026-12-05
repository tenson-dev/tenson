# 01: 建立组织树/RBAC 表结构、幂等 Seed 与 Redis Authorization Snapshot 守卫

**What to build:** 落地整个授权平面（AuthZ）的数据模型、幂等初始化种子与 Redis 权限快照链路，让系统启动初始化后即可使用 **Super Admin** 登录，所有受保护路由都能以声明式 `requirePermission` 按最新权限码集合放行或拒绝请求，并对外暴露 `/api/authz/me` 供前端消费。

**Blocked by:** Spec 02 — 04: 交付 `apps/admin` 登录页、SSR Cookie 透传守卫与模拟登录横幅

**Status:** resolved

- [x] 在 `@workspace/db` 落地组织树与 RBAC 迁移：`data_scope_enum`、`sys_departments`（`BIGINT` 主键、`path LTREE NOT NULL` + GiST 索引）、`sys_roles`、`sys_permissions`、三张联合主键关联表（`sys_user_roles`、`sys_role_permissions`、`sys_role_departments`），并为 `user` 补齐 `dept_id` 外键与 `created_by` 标准列
- [x] 在 `@workspace/shared` 完善系统管理模块全部 **Permission** 常量契约，编写幂等 `seed` 脚本初始化根 **Department**、内置 `super_admin` 角色、初始 **Super Admin** 账号并同步全部代码权限码入库（重复执行不产生重复行也不覆盖自定义绑定）
- [x] 在 `apps/api` 实现独立于 Session 的 Redis **Authorization Snapshot**（`authz:user:{userId}`），扩展 `authMiddleware` 装配完整 `AuthzContext`（`deptId`、`deptPath`、`isSuperAdmin`、`permissions`、`dataScopes`），并提供按用户、角色、部门子树精准失效缓存的辅助能力
- [x] 实现声明式 `requirePermission(required, mode = 'ALL' | 'ANY')` 中间件（**Super Admin** 直通，缺权返回 `403`）以及 `GET /api/authz/me` OpenAPI 路由并同步更新 `@workspace/api-client`
- [x] 通过 Hono `app.request()` + Testcontainers 真实 PostgreSQL 17 + Redis 7 集成测试验证：幂等种子、超管直通、`ALL`/`ANY` 多权限组合校验、精准失效快照后下一次请求即时按新权限生效且不踢用户下线

**Resolution note:** 已落地组织树/RBAC Drizzle Schema 及迁移 `0003_silent_mach_iv.sql`（自动启用 `ltree` 扩展与 GiST 索引）、`@workspace/shared` 全量 `PERMISSION_CATALOG` 与 `AuthzSnapshot` 契约、幂等 `pnpm db:seed` 脚本、`createAuthzService` Redis 权限快照与精准失效、`requirePermission` 与 `GET /api/authz/me`，Testcontainers 全量集成测试通过。
