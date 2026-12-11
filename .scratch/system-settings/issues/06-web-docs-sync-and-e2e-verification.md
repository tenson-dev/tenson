# 06: 文档站同步与全链路 Playwright E2E 验收

**What to build:** 更新文档站关于 **System Setting**、**System Config** 扩展接入、敏感与异常值治理、部署环境变量移除与后台告警行为的说明（同时修正既有文档中过时的配置读取接口描述），并补齐覆盖站点名称全链路一致、恢复默认、动态密码最小长度、匿名首访时区同步与全局默认地区偏好的浏览器 Playwright E2E 回归套件，完成整体交付门禁验收。

**Blocked by:** 02: 恢复默认（Reset）与 /system/configs 托管引导 UI, 03: security 分组与密码最小长度（sys.user.initPasswordMinLength）全链路动态校验, 04: general 分组全局默认 Locale / Time Zone 接入、匿名首访时区同步与移除地区环境变量, 05: retention 分组迁入注册表、移除残余默认种子行与取值优先级验收

**Status:** ready-for-agent

- [ ] 更新 `apps/web` 文档站中系统参数与字典指南，清晰区分 **System Setting** 与 **System Config**，说明纯注册表默认值与 Override-on-Write 机制、单项 `invalid` 修复与敏感值不回显脱敏契约、业务模块接入声明式注册表与泛型 `SettingsReader` 的完整步骤，并修正既有文档中过时的 `getInt` / `getStrictInt` 描述
- [ ] 同步更新 `apps/web` 文档站中的部署环境变量说明、认证与地区偏好说明及异步任务告警说明，反映 `APP_DEFAULT_LOCALE` 与 `APP_DEFAULT_TIMEZONE` 已移除、全局默认地区偏好与任务告警由在线 **System Setting** 驱动（Cron 仍保持 `UTC`）以及匿名无 Cookie 首访的时区同步行为
- [ ] 在 `e2e/` 新增或扩展 Playwright 浏览器 E2E 回归用例，真实端到端验证：空库初始化后 `/system/settings` 各项初始显示「默认」；修改 `sys.name` 后侧栏、移动顶栏、浏览器标题及登出后的 `/login` 页面一致更新；执行恢复默认后恢复出厂名称；修改 `sys.user.initPasswordMinLength` 后表单提示与校验阈值即时更新且原密码仍可登录；匿名无 Cookie 首访登录页时 SSR 首帧采用全局默认时区、客户端挂载后同步为设备时区并写入 `browser:` Cookie；修改全局默认 **Locale** / **Time Zone** 对全新会话生效且不覆盖个人显式偏好；`/system/configs` 正确显示托管标记并阻止越界、改名侵占或删除
- [ ] 执行全仓完成门禁：验证 `pnpm check`（含 `pnpm i18n:check`）、`pnpm openapi:check`、文档站构建/预渲染以及受影响工作区单测、集成测试与 Playwright E2E 全部通过
