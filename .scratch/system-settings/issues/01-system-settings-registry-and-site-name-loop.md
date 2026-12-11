# 01: System Setting 声明式注册底座、受管键保护与 sys.name 全链路闭环

**What to build:** 建立面向二开的代码拥有 **System Setting** 声明式注册表、防并发旧值回填的泛型读取器、敏感值脱敏与单项 `invalid` 状态契约，随首个受管设置 `sys.name` 同步上线底层 `/api/configs` 全套受管键保护，并落地独立的 `/system/settings` 分组表单与 SSR 公开设置注入，端到端打通「空库初始化默认态 → 修改 `sys.name` → 登录/找回/重置页、桌面侧栏、移动顶栏、全站浏览器标题与密码重置邮件主题一致」的第一条验收闭环。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 在 `@workspace/shared` 建立声明式 **System Setting** 注册表契约（支持 `defineSetting` / `defineSettingGroup`、基础字段类型与控件提示、Zod 校验与文本序列化、代码默认值、三语文案 key、`visibility: "public" | "internal"`、`sensitive` 与 `public` 互斥的类型及运行期守卫、`readPolicy: "cached-fallback" | "strict-db"` 及统一敏感键判定谓词），并注册 `general` 分组与 `sys.name`（trim 后 `1..60` 字符、默认 `"TanStack Admin"`、`public`、`cached-fallback`）
- [ ] 在 `@workspace/shared` 权限目录新增独立的 `system:setting:read`（菜单 `/system/settings`）与 `system:setting:update` **Permission**，补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条；从 `@workspace/db` 播种脚本移除 `sys.name` 的默认种子行，确保空库首次初始化后 `sys.name` 处于 `default` 态、保存覆盖值后落库、重复执行播种不写入默认行
- [ ] 在 `apps/api` 落地统一的泛型 `SettingsReader`（同时支持 `cached-fallback` 与 `strict-db` 策略），并在配置缓存层引入代际/版本守卫防止并发读取将写前旧值回填 Redis；提供无需认证的 `GET /api/public/settings`（仅返回 `public` 白名单并接入公开限流），以及受 `system:setting:read` / `system:setting:update` 保护的 `GET /api/settings` 与 `PATCH /api/settings/{group}`
- [ ] 在 `GET /api/settings` 与 `PATCH /api/settings/{group}` 落实单项 `invalid` 与敏感值契约：`GET /api/settings` 区分 `source: "default" | "config" | "invalid"`（`invalid` 时 `value: null`、非敏感项附带诊断原文、不导致整组 `500`）；`PATCH /api/settings/{group}` 接受分组部分字段补丁并在单事务内整体校验与 `UPSERT`（强制 `isBuiltin: true`），允许修复 `invalid` 项或正常保存同组其他字段，记录单条聚合 **Audit Log** 并在提交后失效缓存
- [ ] 落实统一敏感值读取权限与全路径脱敏：`GET /api/settings` 对敏感项返回 `sensitive: true`、`value: null`、`configured: boolean`（`invalid` 亦不回显原文）；`GET /api/configs`、`GET /api/configs/by-key/{key}` 及 `/api/configs` 写接口响应对敏感键（含注册表 `sensitive: true` 与通用敏感键名）统一返回脱敏占位与 `isSensitive: true`、绝不回显明文；`/api/settings/*` 与 `/api/configs*` 写接口在成功与校验/冲突失败（`400`/`409`）时均对 **Audit Log** 执行 fail-closed 脱敏；缓存监控预览脱敏同步识别注册表 `sensitive: true` 键
- [ ] 随 `sys.name` 同步上线底层 `/api/configs` 全套受管键保护：`POST /api/configs` 针对已注册键自动强制 `isBuiltin = true` 并执行注册表校验；`PATCH /api/configs/{id}` 对已注册键校验并锁定 `configKey` 与 `isBuiltin`；**禁止将任意自定义键通过 `PATCH /api/configs/{id}` 改名到尚未落库或已落库的受管键名（返回 `409`）**；`DELETE /api/configs/{id}` 一律拒绝删除已注册键（`409`）；`POST /api/configs/refresh-cache` 同步清空按 key 与公开设置缓存
- [ ] 将密码重置邮件主题改为通过 `SettingsReader` 动态读取 `sys.name`（OpenAPI 与队列看板保持静态标题），执行 `pnpm openapi:sync` 保持 OpenAPI 静态契约零漂移
- [ ] 在 `apps/admin` 根路由 SSR `beforeLoad` 并行拉取 `GET /api/public/settings`（异常静默降级默认值）；全站所有路由 `<title>` 统一为 `{页面标题} - {站点名称}`（根路由兜底 `{站点名称}`），替换登录/找回/重置页、桌面侧栏与移动顶栏的硬编码 `TanStack Admin`；上线声明驱动的 `/system/settings` 分组表单页（展示 `default` / `config` / `invalid` 状态、允许修复 `invalid` 项而不阻断同组其他字段、敏感项留空不改、保存后刷新公开设置并 `router.invalidate()` 即时生效）
- [ ] 补齐注册表单元测试、基于 `ApiTestHarness` 的集成测试（覆盖空库 `default` 态、重跑播种不变、防并发旧值回填缓存、受管键新建/编辑/改名到未落库受管键/删除保护、`invalid` 展示与同组修复、敏感值读取权限与成功/失败审计脱敏及缓存预览脱敏、密码重置邮件主题）以及前端 SSR/标题/表单测试，通过 `pnpm check` 与受影响工作区测试
