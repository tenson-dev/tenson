# 04: 收口全仓 `sysUsers` / `sysSessions` 符号引用并移除旧表兼容别名

**What to build:** 完成 Schema 命名重构的 Expand–Contract 收口阶段，将 `packages/db` 与 `apps/api` 中剩余的旧 `user` / `session` 符号引用全部迁移至规范的 `sysUsers` / `sysSessions`，并删除 `packages/db` 暂留的兼容导出别名，使全库 19 张系统表在 SQL 表名与 TypeScript Schema 符号上彻底一致。

**Blocked by:** 03: 落地 `0013` 瘦身 Schema 与原生 PostgreSQL Cookie Session 认证及治理核心（卸载 Better Auth）

**Status:** ready-for-agent

- [ ] 将 `packages/db` 中所有引用 `user` 外键的业务表 Schema、五级 **Data Scope** 查询构造器及数据库集成测试全部切换为 `sysUsers` / `sysSessions`
- [ ] 将 `apps/api` 中其余非认证业务模块（权限聚合、配置、部门、导出 Worker、任务调度、日志、个人资料与偏好、在线监控、通知、用户查询等）及全部集成测试中的 `schema.user` / `schema.session` 及残留原生 SQL `"user"` 引用切换为 `schema.sysUsers` / `schema.sysSessions` 与 `sys_users` / `sys_sessions`
- [ ] 删除 `packages/db` Schema 导出桶中的 `user`、`session` 临时兼容别名，确保仅暴露 `sysUsers`、`sysSessions`、`sysPasswordResetTokens`
- [ ] 验证 `packages/db` 与 `apps/api` 的 `tsc --noEmit`、`oxlint --type-aware` 及受影响集成测试全部通过
