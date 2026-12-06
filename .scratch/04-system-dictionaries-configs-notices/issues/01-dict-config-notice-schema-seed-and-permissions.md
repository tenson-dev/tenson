# 01: 落地字典、参数、公告表结构迁移、Permission 契约与幂等 Seed

**What to build:** 在 `@workspace/shared` 与 `@workspace/db` 建立 **Dictionary**、**Dictionary Item**、**System Config**、**Notice** 及已读记录（`sys_notice_reads`）的数据模型、SQL 迁移、代码所有 **Permission** 目录和幂等初始种子，为后续三个垂直业务模块提供统一底座。

**Blocked by:** Spec 03 (resolved)

**Status:** resolved

- [x] 在 `@workspace/shared` 新增 Spec 04 权限常量与 `PERMISSION_CATALOG` 条目（`system:dict:*`、`system:config:*`、`system:notice:*`），以及 `DICT_TAG_VARIANTS`、`DICT_CODES`、`NOTICE_TYPES`、`NOTICE_STATUSES` 共享契约
- [x] 在 `@workspace/db` 新增 `sys_dict_types`、`sys_dict_data`（唯一索引 `(dict_type_id, value)` 与受限外键）、`sys_configs`（`config_key` 唯一与 `is_builtin`）、`sys_notices`、`sys_notice_reads`（联合主键 `(notice_id, user_id)`）Schema 并通过 `drizzle-kit generate` 生成迁移 SQL
- [x] 在幂等 `seedRbacCore` 扩展初始化基础 **Dictionary**（通用启停、用户状态、公告类型、任务状态、登录结果）、基础 **Dictionary Item** 与内置 **System Config**，保证重复执行不重复插入也不覆盖人工修改值
- [x] 扩展 `@workspace/db` 与 `apps/api` 集成测试验证新表迁移、唯一约束与幂等 `seed`

**Resolution note:** 已新增 `@workspace/shared` 的 Spec 04 权限目录与系统常量、生成迁移 `0005_nervous_big_bertha.sql` 并扩展幂等 `seedRbacCore`，Testcontainers 集成测试验证通过。
