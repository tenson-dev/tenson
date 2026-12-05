# 02: 实现五级 `buildDataScopeFilter`、防提权校验与 Testcontainers 安全门禁

**What to build:** 在 `@workspace/db` 封装类型安全的五级 **Data Scope** 查询/写入过滤器与防提权安全护栏，并用一套完整的真实 PostgreSQL 17（含 `ltree`）+ Redis 7 集成测试套件锁死所有数据隔离与提权边界，确保后续所有业务模块都有经过实测验证的安全底座可直接复用。

**Blocked by:** 01: 建立组织树/RBAC 表结构、幂等 Seed 与 Redis Authorization Snapshot 守卫

**Status:** resolved

- [x] 在 `@workspace/db` 封装 `buildDataScopeFilter(cols, authz)`，完整支持 `ALL`、`CUSTOM`、`DEPT`、`DEPT_AND_CHILD`（利用 `ltree <@` 命中 GiST 索引）、`SELF` 五种范围
- [x] 严格实现多 **Role** 逻辑并集（OR）与无有效角色（含所有角色均停用或异常空 `deptId` 落入部门范围分支）时的 Fail-Closed（恒返回 0 行）不变量
- [x] 提供统一的读写 Data Scope 校验约定与防提权校验辅助器（拦截非 **Super Admin** 授予超出自身权限码集合的权限，以及修改/停用/删除/模拟 **Super Admin** 或内置 `super_admin` 角色）
- [x] 建立 Testcontainers 真实 PostgreSQL 17 + Redis 7 安全回归测试套件并全部通过，覆盖：单角色五级范围、多角色并集（如 `CUSTOM + SELF`、`DEPT + CUSTOM`）、多层级子树命中与兄弟部门隔离、无角色/停用角色返回 0 行、异常空部门兜底与防提权拦截

**Resolution note:** 已在 `packages/db/src/data-scope.ts` 落地 `buildDataScopeFilter`、`withDataScope`、`isDeptInDataScope` 及全套防提权护栏（`assertNotSuperAdminRole`、`assertCanMutateTargetUser`、`assertPermissionsWithinActorScope`、`assertDataScopeWithinActorScope`），并通过 `packages/db/src/data-scope.integration.test.ts` 在真实 PostgreSQL 17（`ltree` + GiST 索引）+ Redis 7 上锁死全部安全回归用例。
