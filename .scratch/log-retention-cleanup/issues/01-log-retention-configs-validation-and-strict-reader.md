# 01: 日志留存内置 System Config、写时校验与严格整数读取器

**What to build:** 运维管理员在系统初始化后开箱即获得三项受保护的内置 **System Config**（`sys.log.auditRetentionDays = 180`、`sys.log.loginRetentionDays = 90`、`sys.log.jobRetentionDays = 30`），重复播种幂等且不覆盖人工修改；在「系统参数」接口创建或更新这三项配置时强制校验 `0..3650` 纯非负整数（拒绝非纯数字、负数、带单位后缀或越界值并返回 `400`，合法值与 `0` 即时生效并刷新缓存）；同时运行时配置读取器升级为严格整数解析并显式区分「缺失 / 合法 / 非法」三态，为后续清理任务的 fail-safe 防误删护栏提供可靠基础。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 在 `@workspace/shared` 集中定义三项日志留存配置键常量（`sys.log.auditRetentionDays`、`sys.log.loginRetentionDays`、`sys.log.jobRetentionDays`）、默认留存天数（`180 / 90 / 30`）、合法留存范围（`0..3650`）以及默认批大小与单轮上限范围常量，作为全仓单一真相
- [ ] 在 `@workspace/db` 核心初始化播种逻辑中幂等写入三项 `isBuiltin: true` 的内置留存 **System Config**，重复运行播种既不重复创建也不覆盖运维修改过的值，并同步更新数据层与权限集成测试中的既有播种计数断言
- [ ] 在 `configs` 模块创建与更新流程中对三项 `sys.log.*RetentionDays` 内置配置接入写时校验：仅允许 `0..3650` 纯非负整数（拒绝 `"never"`、`"-1"`、`"30d"`、小数或 `3651` 等非法值并返回 `400` 领域错误），合法修改（含 `"0"`）正常落库、记录 **Audit Log** 并立即失效 Redis 参数缓存
- [ ] 升级运行时配置读取器（`ConfigRuntimeReader`）采用严格整数解析（拒绝带尾随字符的宽松解析）并支持明确区分配置行「缺失（`default`）」、「存在且合法（`config`）」与「存在但非法或越界（`invalid`）」，同时保持既有 **Export Job** 过期清理调用方行为完全兼容
- [ ] 补齐单元测试与基于真实 PostgreSQL / Redis 的集成测试，验证幂等播种、三项配置写时合法/非法边界、缓存失效同步与运行时严格读取三态语义，并确保 `pnpm check` 与受影响工作区测试全绿
