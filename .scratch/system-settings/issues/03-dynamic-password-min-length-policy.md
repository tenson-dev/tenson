# 03: security 分组与密码最小长度（sys.user.initPasswordMinLength）全链路动态校验

**What to build:** 将 `sys.user.initPasswordMinLength` 迁入 `security` 分组并从播种脚本移除其默认行，打通全站 5 处密码写入的即时生效校验与前端表单动态提示，确保保存成功后 5 个写入入口立即按新下限生效（不受并发读取旧值回填缓存影响），同时保证调高下限后存量 **User** 仍可凭原密码正常登录且既有复杂度规则不变。

**Blocked by:** 01: System Setting 声明式注册底座、受管键保护与 sys.name 全链路闭环

**Status:** ready-for-agent

- [ ] 在 `@workspace/shared` 注册 `security` 分组与 `sys.user.initPasswordMinLength`（`integer`、`8..64`、默认 `8`、`visibility: "public"`、`readPolicy: "cached-fallback"`），从 `@workspace/db` 播种脚本移除该键的默认行，并扩展共享验证文案格式化机制以支持带 `{min}` 参数的动态三语校验消息，消除硬编码 `8` 位提示
- [ ] 在 `apps/api` 全部 5 处密码写入入口接入运行时最小长度校验——创建 **User**、管理员重置密码、Excel 批量导入（同步动态化导入模板说明文案）、**User** 自助修改密码与密码找回重置——保存新下限成功后立即按 `SettingsReader` 读取的最新下限执行强校验并返回带 `{min}` 参数的本地化验证错误
- [ ] 保持登录接口豁免密码最小长度策略（调高下限后历史较短密码仍可正常登录），并保持既有密码复杂度边界不变（管理员创建/重置/导入仅校验长度，自助改密与找回密码维持字母+数字要求）
- [ ] 在 `apps/admin` 中让创建 **User** 弹窗、管理员重置密码弹窗、个人中心修改密码面板以及未登录态重置密码页（`/reset-password`）统一从公开设置读取当前最小长度，动态驱动前端校验规则与三语长度提示文案，并在 `/system/settings` 的 `security` 分组支持完整编辑与即时生效
- [ ] 补齐共享包单元测试、`ApiTestHarness` 集成测试与前端密码表单测试：显式验收空库初始化为 `default` 且重跑播种不变、保存后 5 处写入立即按新下限校验、**并发读取与保存交错时旧值不会被写回缓存导致策略回退**、调高下限后存量 **User** 原密码仍可登录，通过 `pnpm check`、`pnpm openapi:check` 与受影响工作区测试
