# 01: i18n 基础契约、偏好双层存储与热切换主干

**What to build:** 打通后台全栈国际化与用户级 **Time Zone** 的首条端到端主干：在全仓建立 `zh-CN`（默认）、`en-US` 与 `ja-JP` 三语基础设施及统一运行时，支持 **User** 在登录前与登录后无刷新热切换 **Locale**、在个人中心「偏好设置」中持久化 **Locale** 与 **Time Zone**（支持「跟随浏览器」自动模式），确保 SSR 首帧无水合错配、API 请求自动感知有效语言与时区、**Impersonation** 期间严格隔离操作者自身偏好，并建立 `pnpm check` 词条一致性自动化门禁。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 根工作区依赖目录收敛引入 `use-intl`（v4）与 `@date-fns/tz`，锁文件同步更新且所有依赖分类符合既有包边界守卫（无反向依赖或构建工具泄漏至运行时依赖）。
- [ ] `@workspace/shared` 新增纯零额外运行时依赖的 `./i18n` 子入口，导出 `SUPPORTED_LOCALES`（`zh-CN`、`en-US`、`ja-JP`）、`DEFAULT_LOCALE`（`zh-CN`）、`Accept-Language` 权重解析与语言前缀归一回退函数（`zh* -> zh-CN`、`en* -> en-US`、`ja* -> ja-JP`）、基于运行期 `Intl.supportedValuesOf("timeZone")` 的 IANA **Time Zone** 校验函数，以及跨前后端共享的三语领域词条结构。
- [ ] `@workspace/db` 为 `user` 表新增可空 `locale` 与 `timezone` 列并生成可重复执行的 Drizzle SQL 迁移；`GET /api/me` 返回当前 **User** 的 `locale` 与 `timezone`；新增受保护的 `PATCH /api/me/preferences` OpenAPI 端点支持局部更新（允许 `timezone: null` 恢复跟随浏览器），写操作纳入 **Audit Log**，且当当前 **Session** 处于 **Impersonation** 状态时明确拒绝改写目标 **User** 的偏好列；同步完成 `pnpm openapi:sync` 且 `pnpm openapi:check` 零漂移。
- [ ] `apps/api` 新增请求级语言与时区解析中间件，按 `Accept-Language` > `admin-locale` Cookie > 非模拟态 `user.locale` > 浏览器 `Accept-Language` > `zh-CN` 与 `X-Timezone` > `admin-timezone` Cookie > 非模拟态 `user.timezone` > 部署默认 `APP_DEFAULT_TIMEZONE`（默认 `Asia/Shanghai`）写入请求上下文，并提供基于 `use-intl/core` 的无状态请求翻译器工厂（零全局可变状态）。
- [ ] `@workspace/api-client` 与管理端 SSR 请求代理自动转发 `Accept-Language` 与 `X-Timezone` 请求头，使客户端与 SSR 请求携带当前激活偏好。
- [ ] `apps/admin` 通过 `admin-locale` 与 `admin-timezone` Cookie 及同构加载在 SSR 首帧即精准输出 `<html lang>` 与 `<IntlProvider>`，按语种拆分懒加载三语词条包（首屏仅加载当前激活语种），当 `user.timezone === null` 且未写入 Cookie 时客户端挂载后自动探测并同步浏览器 IANA 时区。
- [ ] 在登录认证页右上角、登录后顶栏/用户菜单提供 **Locale** 快捷切换，在个人中心新增「偏好设置」Tab 统一管理 **Locale** 与 **Time Zone**（含「跟随浏览器」选项）；切换偏好时原地热更新文案、`<html lang>`、路由 `head()` 与受影响查询缓存而不整页重载，并在 **Impersonation** 期间仅更新操作者本地 Cookie、不调用偏好持久化接口。
- [ ] 接入 `pnpm check` 的词条静态一致性检查脚本，强制校验所有 `zh-CN` / `en-US` / `ja-JP` 词条的 Key 集合完全一致、ICU 占位变量一致且无空翻译；补齐共享解析/校验单测、API 偏好与 **Impersonation** 集成测试及管理端 Cookie/SSR 单元测试，确保 `pnpm check` 与受影响测试全绿。
