# 02: 恢复默认（Reset）与 /system/configs 托管引导 UI

**What to build:** 为 `/system/settings` 补齐单项与整组「恢复默认」能力以完整闭合 Override-on-Write 生命周期（含一键清除 `invalid` 损坏行并验证重跑播种仍维持默认态），并在 `/system/configs` 底层键值表展示受管键标识、敏感值脱敏显示与直达 `/system/settings` 对应分组的快捷跳转入口。

**Blocked by:** 01: System Setting 声明式注册底座、受管键保护与 sys.name 全链路闭环

**Status:** ready-for-agent

- [ ] 在 `apps/api` 新增 `POST /api/settings/{group}/reset`（需 `system:setting:update` 权限），支持可选 `{ keys?: string[] }`（传键列表恢复指定项，省略则恢复整组），校验所有目标键属于该分组后在单事务中删除对应 `sys_configs` 覆盖行（支持清除 `config` 与 `invalid` 覆盖行）、记录单条聚合 **Audit Log**（对敏感键 `before` 快照严格脱敏，失败同样 fail-closed 脱敏）并在提交后失效受影响缓存，同步更新 OpenAPI 静态契约
- [ ] 在 `apps/admin` 的 `/system/settings` 页面为处于 `config` 或 `invalid` 状态的设置项提供单项「恢复默认」入口，在分组操作区提供带二次确认弹窗的「恢复本组默认」操作；重置成功后原地刷新表单值与 `default` 态标记、刷新公开设置上下文并调用 `router.invalidate()`
- [ ] 在 `GET /api/configs` 列表响应中标示受管 **System Setting** 所属分组信息，并在 `/system/configs` 表格为受管键渲染「受系统设置托管」徽标与前往 `/system/settings` 对应分组的快捷入口、对敏感键以脱敏态清晰提示（支持 `zh-CN` / `en-US` / `ja-JP` 三语）
- [ ] 补齐 `ApiTestHarness` 集成测试与前端测试，验证单项/整组恢复默认（含从 `config` 与 `invalid` 恢复回 `default`）、恢复默认后重复执行播种脚本仍保持 `default` 态、敏感项重置审计脱敏以及 `/system/configs` 托管入口展示，通过 `pnpm check` 与受影响工作区测试
