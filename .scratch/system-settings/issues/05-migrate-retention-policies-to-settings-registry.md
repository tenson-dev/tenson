# 05: retention 分组迁入注册表、移除残余默认种子行与取值优先级验收

**What to build:** 将导出文件保留天数与三类日志留存天数全部迁入 **System Setting** 注册表的 `retention` 分组，彻底清空播种脚本中全部 6 条受管设置的默认行，移除原有配置读取模块中的硬编码留存特判，并保持留存任务「`payload` 显式值 > 全局设置 > 代码默认」取值顺序及 `strict-db` 非法值修复与 fail-safe 保护零回归。

**Blocked by:** 01: System Setting 声明式注册底座、受管键保护与 sys.name 全链路闭环, 02: 恢复默认（Reset）与 /system/configs 托管引导 UI

**Status:** ready-for-agent

- [ ] 在 `@workspace/shared` 注册 `retention` 分组与 4 项内部设置：`sys.export.retentionDays`（`1..365`，默认 `7`，`internal`，`cached-fallback`）以及 `sys.log.auditRetentionDays`（`0..3650`，默认 `180`）、`sys.log.loginRetentionDays`（`0..3650`，默认 `90`）、`sys.log.jobRetentionDays`（`0..3650`，默认 `30`），三类日志留存声明 `internal` 与 `strict-db` 策略，并补齐三语标签与「0 表示永久保留」说明文案
- [ ] 从 `@workspace/db` 播种脚本移除上述 4 项留存默认行（至此全部 6 条受管设置默认行均从播种脚本清除），验证空库首次初始化后全部 8 项已注册 **System Setting** 均为 `default` 态、保存覆盖值后落库、恢复默认时删除覆盖行、重复执行播种脚本后仍保持 `default` 态
- [ ] 重构 `apps/api` 的配置读取与校验模块，删除手写 `retentionSpecs` 与独立解析特判，改为由注册表驱动的泛型 `SettingsReader` 统一服务于异步 **Export Job** 产物过期计算、过期导出清理任务与日志留存自动清理任务，并确保 `GET /api/public/settings` 绝不暴露这 4 项 `internal` 设置
- [ ] 严格保持并验证留存天数三层取值顺序——**任务 `payload` 显式值 > 全局 **System Setting** 有效值 > 配置行缺失时的代码默认值**——显式覆盖「日志清理任务 `payload` 显式指定 `0` 时，即使全局设置为正数，该表也永久保留并跳过清理」与「导出清理任务 `payload` 覆盖优先于全局设置」；同时保持日志留存 `strict-db` 直查数据库与非法值 fail-safe（跳过该表、标记 **Job Log** 失败并触发告警）
- [ ] 在 `/system/settings` 的 `retention` 分组验证完整查看、校验、原子保存、单项/整组恢复默认，以及当某项日志留存数据库值被直接改坏为 `invalid` 时，管理接口准确表达该项 `invalid`、管理员可直接保存修复或恢复默认且不影响同组其他留存项的正常编辑，同时 `/system/configs` 继续施加受管徽标、校验与防删除保护
- [ ] 运行并补齐配置管理、导出清理与日志留存清理全套 `ApiTestHarness` 集成测试及前端表单测试，确保 `pnpm check` 与受影响工作区测试全绿
