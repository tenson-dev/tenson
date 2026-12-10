# 02: 将 User 与 Role 反越权治理收口至授权模块

**What to build:** 重塑数据层与后端授权模块之间的职责接缝，让数据层专注五级 **Data Scope** SQL 谓词与批量 **Department** 范围过滤（消除批量导入模板的 N+1 查库），将全部业务反提权守卫与不可绕过的目标 **User** 校验收口至 `apps/api` 的授权模块，直接抛出强类型领域错误并消除重复查库与双层 **Role** 守卫。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `packages/db` 的 **Data Scope** 模块移除弱类型 `AuthorizationGuardError` 与所有业务反提权守卫函数，仅保留五级 **Data Scope** SQL 构造器、组织树子树过滤器、列映射与组织树咨询锁常量，并提供单一批量 **Department** 范围过滤接口（单部门判定委托给批量接口）
- [ ] **User** 批量导入模板生成改用批量 **Department** 范围过滤，消除按部门循环逐条查库的 N+1 查询
- [ ] 全部反提权守卫（含 **Super Admin** 保护、**Permission** 子集校验、**Data Scope** 覆盖校验与 **Impersonation** 限制）统一收口至 `apps/api` 授权模块并直接抛出受类型检查的领域错误键，同步删除后端错误处理器中针对 `AuthorizationGuardError` 的特殊分支与不安全类型强转
- [ ] 目标 **User** 可治理校验接口移除可跳过 **Data Scope** 的旁路标志与外部预查兜底参数，改为在单一不可绕过入口内按需获取行锁并一次返回目标身份、部门路径与权威 **Authorization Snapshot**，清除 **User** 模块中的多层浅层包装并减少更新路径的冗余查库
- [ ] **Role** 治理将 **Super Admin** 角色保护与角色可治理校验合并为单一入口，消除创建、更新、删除路径上背靠背调用两套守卫的重复
- [ ] 将原数据层反提权用例迁移至 `apps/api` 授权集成测试并补充受限 **Data Scope** 导入模板过滤回归测试；保留 `packages/db` 的 SQL **Data Scope** 与批量 **Department** 范围集成测试；同步更新相关 `AGENTS.md` 边界说明，全仓 `pnpm check` 与受影响测试全绿
