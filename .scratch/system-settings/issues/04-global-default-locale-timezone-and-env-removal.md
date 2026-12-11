# 04: general 分组全局默认 Locale / Time Zone 接入、匿名首访时区同步与移除地区环境变量

**What to build:** 将全局默认 **Locale**（`sys.i18n.defaultLocale`）与全局默认 **Time Zone**（`sys.i18n.defaultTimezone`）接入 `general` 分组，直接彻底移除 `APP_DEFAULT_LOCALE` 与 `APP_DEFAULT_TIMEZONE` 环境变量及其构建与容器透传，打通 API 请求偏好、Worker 在线告警与 Admin SSR 首帧回退，并补齐匿名无 Cookie 首访在客户端挂载后同步浏览器设备时区的行为。

**Blocked by:** 01: System Setting 声明式注册底座、受管键保护与 sys.name 全链路闭环

**Status:** ready-for-agent

- [ ] 在 `@workspace/shared` 的 `general` 分组注册 `sys.i18n.defaultLocale`（`enum: zh-CN | en-US | ja-JP`，默认 `"zh-CN"`，`public`，`cached-fallback`）与 `sys.i18n.defaultTimezone`（IANA `isTimeZone` 校验，控件提示 `timezone`，默认 `"Asia/Shanghai"`，`public`，`cached-fallback`），不向播种脚本预插任何默认行；扩展共享地区偏好解析函数支持动态传入 `defaultLocale` 与 `defaultTimezone`
- [ ] 直接移除全仓 `APP_DEFAULT_LOCALE` 与 `APP_DEFAULT_TIMEZONE` 环境变量定义及其在环境变量示例、构建任务透传、生产容器编排、前端构建注入与后端开发规范中的全部引用，同步刷新 OpenAPI 契约（如有变更）
- [ ] 在 `apps/api` 更新请求偏好中间件与 **Scheduled Job** Worker / 失败告警邮件，改为通过 `SettingsReader` 实时读取在线 **System Setting** 的全局默认 **Locale** 与 **Time Zone**，验证修改在线设置后无需重启 Worker 告警即按新地区偏好渲染，同时确保个人显式偏好优先、**Impersonation** 隔离及所有 **Scheduled Job** Cron 继续严格按 `UTC` 调度
- [ ] 在 `apps/admin` 的声明驱动 `/system/settings` 表单中为 `timezone` 控件提示复用个人偏好模块的 IANA 时区检索下拉；使 SSR 与客户端地区偏好加载消费根上下文公开设置中的全局默认 **Locale** / **Time Zone**；修复地区偏好控制器，使匿名无 Cookie 首访者（未登录）在 SSR 首帧采用全局默认 **Time Zone** 渲染、客户端挂载后自动探测并同步浏览器设备时区并写入 `browser:` 前缀 Cookie（不请求个人偏好持久化接口），同时保持首次访问浏览器 `Accept-Language` 优先于全局默认 **Locale** 与 **Impersonation** 隔离不变
- [ ] 补齐共享包、API 请求偏好与 Worker 告警集成测试以及 Admin SSR + 地区偏好控制器测试（覆盖环境变量彻底移除、Worker 告警使用在线设置、Cron 严格 `UTC`、匿名无 Cookie 首访 SSR 首帧全局默认时区 → 客户端挂载同步设备时区与 Cookie、个人偏好不漂移），通过 `pnpm check` 与受影响工作区测试
