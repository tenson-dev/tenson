# Spec: 系统设置（System Settings）二开底座与内置运行联动

**Status:** ready-for-agent
**Depends on:** 04-system-dictionaries-configs-notices, 05-audit-logs-and-api-security, 07-async-jobs-and-scheduler, 08-object-storage-and-excel-io, i18n, log-retention-cleanup, native-cookie-session-authn
**Related ADRs:** ADR-0002, ADR-0005, ADR-0006, ADR-0008, ADR-0009, ADR-0010, ADR-0011, ADR-0012

## Problem Statement

当前管理后台已经具备基于底层键值表管理 **System Config** 的能力，权限、Redis 缓存与 **Audit Log** 也已完备，但作为面向管理员和二开团队的系统底座，仍存在三类核心断点：

1. **缺乏面向管理员的分组设置入口**：管理员只能面对平铺的纯文本键值表和通用多行文本框，看不出各项配置属于哪一业务域、合法取值范围是什么、当前值是默认值还是已被修改、是否损坏为非法值，也没有一键恢复默认的能力；普通业务管理员也无法在不开放任意键值增删权限的前提下安全修改常规设置。
2. **已预置的关键 **System Config** 与真实运行逻辑脱节**：
   - `sys.name` 虽然可以在后台编辑保存，但登录/找回密码页、桌面侧栏、移动顶栏、浏览器标题以及密码重置邮件主题仍写死为 `TanStack Admin`，修改后无任何可见变化。
   - `sys.user.initPasswordMinLength` 虽然可以编辑保存，但管理员创建 **User**、管理员重置密码、Excel 批量导入、**User** 自助改密与找回密码重置 5 处均固定校验 `8` 位，修改后实际行为不变。
3. **缺少可复用的二开扩展契约与一致的配置边界**：
   - 现有校验与读取逻辑仅对导出和日志留存做了局部硬编码特判，且默认行硬编码在初始化播种脚本中；新增业务模块若要接入可热更新配置，必须重复手写表单、前后端校验、缓存失效与默认值回退。
   - 全局默认 **Locale** 与 **Time Zone** 仍通过部署级环境变量控制，无法由管理员在线调整并热生效，且跨端需要额外的构建与容器透传胶水。

## Solution

在开发阶段、空库首次初始化的前提下，基于既有 **System Config** 键值存储、Redis 缓存与 **Audit Log** 体系，建立代码拥有的声明式 **System Setting** 底座，并将全站关键设置按垂直切片接入真实运行链路：

1. **代码拥有的声明式 **System Setting** 注册表与统一读取器**：在共享层声明每个 **System Setting** 的键名、所属分组、数据类型、Zod 校验与序列化、代码默认值、三语界面文案、可见性白名单（公开或内部）、敏感脱敏标记与读取策略（带防旧值回填保护的缓存回退，或直查数据库严校验）。业务模块按同一声明注册即可自动获得分组表单渲染、前后端一致校验、类型化读取、敏感脱敏与缓存一致性，无需新增数据库表或重复手写表单。
2. **纯覆盖存储（Override-on-Write）与独立 `/system/settings` 分组页面**：默认值统一由代码注册表提供，从初始化播种脚本移除全部 6 条受管设置的默认行，使空库首次初始化与重跑播种后所有未自定义设置均干净呈现「默认」态；仅在管理员保存覆盖值时落库，恢复默认时删除覆盖行。保留 `/system/configs` 管理未注册自定义键值，同时在 `sys.name` 上线之初即同步启用全套受管键保护（覆盖新建、编辑、删除及自定义键改名到未落库受管键名）。
3. **显式白名单公开通道、非法值自愈与敏感值不回显契约**：提供只读公开设置端点在根路由 SSR 阶段并行注入，保证登录页、侧栏、移动顶栏与 `{页面标题} - {站点名称}` 浏览器标题首屏一致且异常静默降级；管理接口显式支持单项 `invalid` 状态与组内部分字段提交，允许修复或重置异常项而不阻断同组其他字段；敏感项在全部管理读取接口、成功与失败 **Audit Log** 及缓存监控预览中统一脱敏、绝不回显明文。
4. **全量内置设置打通真实行为并直接移除地区环境变量**：上线 `general`（站点名称、全局默认 **Locale**、全局默认 **Time Zone**）、`security`（用户密码最小长度，保存后立即生效于 5 处密码写入并保持登录豁免）与 `retention`（导出与三类日志留存，保持 `payload > 全局设置 > 代码默认` 取值顺序）三个分组；直接移除 `APP_DEFAULT_LOCALE` 与 `APP_DEFAULT_TIMEZONE` 及构建/容器透传，地区默认回退链收敛为「个人偏好 > **System Setting** > 代码常量」，同时修齐匿名无 Cookie 首访的客户端设备时区同步。

## User Stories

1. 作为二开业务开发者，我希望在共享层通过声明式 API 注册一个新分组或新 **System Setting**（指定键名、数据类型、Zod 校验、默认值、i18n 文案、公开边界、敏感标记与读取策略），以便后端读取、API 校验与后台分组表单自动生效，而无需修改数据库结构或手写表单页面。
2. 作为二开业务开发者，我希望设置注册表在类型检查与启动初始化阶段就禁止同时声明「公开可见」与「敏感脱敏」，以便从根源上防止密钥类 **System Setting** 被误暴露到未登录接口。
3. 作为二开业务开发者，我希望后端提供统一的泛型设置读取器，自动按照每个 **System Setting** 声明的读取策略处理防旧值回填的 Redis 缓存或直查 PostgreSQL，以便业务代码不再散落手写字符串解析和重复默认值常量。
4. 作为二开业务开发者，我希望所有受管 **System Setting** 的默认值统一由代码注册表提供、无需在初始化播种脚本预插任何默认行，空库首次初始化后全部显示为「默认」态，且重复执行播种脚本不会把未修改或已恢复默认的设置重新写入数据库，以便保持单一真相。
5. 作为系统安全管理员，我希望将日常分组设置权限（`system:setting:read` / `system:setting:update`）与底层原始键值管理权限（`system:config:*`）解耦，以便只授予普通管理员安全的分组表单访问权，而不必开放任意 **System Config** 的增删能力。
6. 作为 **Super Admin** 或已授权管理员，我希望在侧栏进入独立的「系统设置」（`/system/settings`）页面并按业务分组浏览与编辑所有已注册 **System Setting**，以便按业务语义而非原始键名管理系统行为。
7. 作为后台管理员，我希望在 `/system/settings` 表单中看到每个设置项的三语名称、说明文案、合法范围提示以及当前是「默认（`default`）」、「已修改（`config`）」还是「配置异常（`invalid`）」状态，以便明确识别偏离默认值或已损坏的配置。
8. 作为后台管理员，我希望当某项设置因外部直改数据库而变为非法值（`invalid`）时，管理接口与页面不会整组报错崩溃，而是明确标出该项异常，允许我直接填写合法新值保存修复或点击恢复默认，同时不影响我在同一分组内正常编辑和保存其他健康字段。
9. 作为后台管理员，我希望修改某个分组内的一个或多个 **System Setting** 并点击保存时，后端按提交的部分字段在单个事务内整体校验并原子落库，任意已提交项不合法时整组回滚并返回清晰的字段级错误，以便不会留下半生效的脏状态。
10. 作为安全审计员，我希望管理员保存某个设置分组或执行恢复默认时，系统生成一条聚合 **Audit Log**，仅记录实际发生变化的键的 `before` / `after` 变更明细；且无论请求成功还是因校验/冲突失败，所有敏感设置的值在请求体与 diff 中均严格脱敏，以便安全追溯每次变更。
11. 作为安全管理员，我希望所有敏感 **System Setting** 与命中敏感键名规则的 **System Config** 在 `/api/settings`、`/api/configs` 列表、`/api/configs/by-key/{key}` 按键查询、变更接口响应以及缓存监控预览中绝不回显明文密钥（仅在后端运行态内部读取），同时管理员仍可通过在设置页输入新值覆盖或恢复默认进行运维。
12. 作为后台管理员，我希望在 `/system/settings` 中可以对单个已被修改或处于 `invalid` 状态的 **System Setting** 一键恢复默认，也可以经二次确认后将整个分组恢复默认，恢复后系统删除对应覆盖记录并回到代码默认值，以便安全回滚误配置。
13. 作为后台管理员，我希望在 `/system/settings` 修改站点名称（`sys.name`）保存成功后，当前浏览器的桌面侧栏、移动顶栏与浏览器标签页标题无需手动刷新立即更新，以便马上确认修改效果。
14. 作为未登录访问者或后台 **User**，我希望站点名称修改后，登录页、忘记密码页、重置密码页、后台侧栏、移动顶栏以及所有路由的浏览器标题（统一为 `{页面标题} - {站点名称}`，根路由兜底 `{站点名称}`）保持完全一致且首屏 SSR 零闪烁。
15. 作为发起密码找回的 **User**，我希望收到的密码重置邮件主题采用后台当前配置的 `sys.name`，以便品牌名称在登录界面与系统邮件中保持一致。
16. 作为后台管理员，我希望系统保持 `sys.name` 为单语言文本（trim 后 `1..60` 字符）且不影响开发运维侧的 OpenAPI 与队列看板静态标题，以便聚焦核心品牌展示而不过度复杂化多语言模型。
17. 作为访问后台的任意 **User**，我希望即使公开设置接口在 SSR 期间临时超时或异常，页面也能静默降级到代码默认值完成渲染，绝不因配置服务抖动导致登录页或后台白屏。
18. 作为安全管理员，我希望在「安全策略」分组将用户密码最小长度（`sys.user.initPasswordMinLength`）调整为 `8 ~ 64` 之间的任意整数并保存成功后，创建 **User**、管理员重置密码、Excel 批量导入 **User**、**User** 自助改密以及找回密码重置 5 个入口立即按新下限校验，即使存在并发读取也不会将旧值写回缓存导致策略回退。
19. 作为安全管理员，我希望调高密码最小长度后，历史已存在的 **User** 仍可凭原有较短密码正常登录（登录接口不受最小长度提升影响），以便策略升级不会把存量操作员锁在系统之外。
20. 作为使用忘记密码重置页面的未登录 **User** 或操作用户管理弹窗的管理员，我希望界面上的密码要求说明、Excel 导入模板说明以及校验失败提示都动态显示当前配置的 `{min}` 最小长度，而不是写死的 `8` 位，以便一次输入就能满足当前策略。
21. 作为安全管理员，我希望本次仅动态化密码最小长度，保持既有复杂度规则不变（管理员创建/重置/导入仅校验长度，自助改密与找回密码继续要求包含字母和数字），以便策略边界清晰可控。
22. 作为后台管理员，我希望在「基础设置」分组在线配置全局默认 **Locale**（`zh-CN` / `en-US` / `ja-JP`）与全局默认 **Time Zone**（完整 IANA 时区检索选择），以便无需改环境变量或重新部署就能调整站点默认地区偏好。
23. 作为已设置个人 **Locale** 或 **Time Zone** 偏好的 **User**（或处于 **Impersonation** 中的操作员），我希望管理员修改全局默认 **Locale** / **Time Zone** 时，我的个人显式偏好与 Cookie 仍优先于全局默认生效，以便不被全局变更打断个人工作流。
24. 作为匿名首次访问系统且无 Cookie 的访问者，我希望界面 **Locale** 仍优先匹配浏览器 `Accept-Language`（未命中支持语种时回落全局默认 **Locale**）；对于 **Time Zone**，SSR 首帧采用全局默认 **Time Zone** 渲染，客户端挂载后自动探测并同步浏览器设备时区（写入 `browser:` 前缀 Cookie，无需登录持久化），以便兼顾首屏一致性与本地化体验。
25. 作为运维管理员，我希望无请求上下文的后台 **Scheduled Job** 失败告警邮件实时读取在线 **System Setting** 中的全局默认 **Locale** 与 **Time Zone** 渲染，修改系统设置后无需重启 Worker 即生效，同时所有 **Scheduled Job** 的 Cron 调度执行基准依然严格锁定 `UTC`，以便杜绝时区偏移导致定时任务漂移。
26. 作为部署与运维工程师，我希望直接移除 `APP_DEFAULT_LOCALE` 与 `APP_DEFAULT_TIMEZONE` 环境变量及其构建、容器与任务透传配置，使环境变量仅负责基础设施、拓扑与安全密钥，不再出现「修改环境变量重启后却被数据库配置覆盖」的双真相源困惑。
27. 作为运维管理员，我希望导出文件保留天数（`sys.export.retentionDays`）以及 **Audit Log**、**Login Log**、**Job Log** 三项留存天数统一归入「数据留存」分组在 `/system/settings` 编辑，并严格保持「任务 `payload` 显式值 > 全局 **System Setting** > 配置行缺失时的代码默认值」取值顺序（特别是日志清理任务 `payload` 显式指定 `0` 时，即使全局设置为正数也永久保留并跳过清理），其中导出留存保持缓存回退读取、三类日志留存保持直查 PostgreSQL 与非法值 fail-safe 保护。
28. 作为运维或二开管理员，我希望保留底层「参数管理」（`/system/configs`）继续管理未注册的自定义 **System Config**；但从首批受管设置 `sys.name` 上线起，底层参数接口即对全部已注册 **System Setting** 键生效统一保护——包括新建时强制 `isBuiltin = true` 并校验、编辑时校验并锁定键名与内置标记、禁止将自定义键改名到任何已注册键名（即使尚未落库）、禁止删除已注册键，且列表中展示「受系统设置托管」标记与快捷跳转入口。
29. 作为运维管理员，我希望在 `/system/configs` 点击「刷新缓存」后，底层按 key 缓存与公开运行时设置缓存一并清空，以便在排查数据库直改或缓存异常时一键恢复一致。
30. 作为使用中文、英文或日文界面的管理员，我希望 `/system/settings` 页面的分组名称、字段标签、帮助说明、状态徽标（含异常态）、确认弹窗与动态校验提示在 `zh-CN`、`en-US`、`ja-JP` 三语下完整一致且通过全仓 i18n 门禁检查。

## Implementation Decisions

- **领域模型与术语边界（ADR-0012）**：
  - 在共享层建立代码拥有的声明式 **System Setting** 注册表，底层继续复用既有 `sys_configs`（**System Config**）表，不新增数据库表、不向 `sys_configs` 添加字段元数据列、无需数据库迁移。
  - **System Setting** 仅表示在代码中显式声明的受管设置；未注册的自由键值对仍归属 **System Config**，由 `/system/configs` 继续管理。
- **共享层声明式注册表契约（`@workspace/shared`）**：
  - 保持 `@workspace/shared` 的 `zod`-only 运行时依赖边界，提供 `defineSetting`、`defineSettingGroup` 与注册表装配接口。
  - 每个设置定义声明：`key`、`group`、值类型（`string`、`integer`、`boolean`、`enum`，以及可选控件语义提示如 `timezone`）、Zod 校验与文本序列化/反序列化规则、代码默认值、三语 i18n 标签与描述 key、`visibility`（`"public" | "internal"`，默认 `"internal"`）、`sensitive`（默认 `false`）、`readPolicy`（`"cached-fallback" | "strict-db"`，默认 `"cached-fallback"`）。
  - 在 TypeScript 类型层与注册表初始化期双重禁止 `visibility: "public"` 与 `sensitive: true` 同时存在；暴露统一敏感键判定谓词（注册表 `sensitive: true` **或** 共享 `isSensitiveKey` 规则），供全部管理接口、审计脱敏与缓存监控预览共享单一真相。
  - 扩展共享验证消息格式化能力，支持将参数（如 `{min}`）从 Zod 校验问题透传至三语验证文案，消除硬编码 `8` 位提示。
  - 扩展区域偏好解析函数以接收动态 `defaultLocale` 与 `defaultTimezone`（缺省回退代码常量 `zh-CN` / `Asia/Shanghai`）。
- **Permission 目录与纯注册表默认初始化（`@workspace/shared`、`@workspace/db`）**：
  - 遵循 ADR-0005，在代码权限目录新增 `system:setting:read`（菜单类型，指向 `/system/settings`）与 `system:setting:update`（动作类型，控制保存与恢复默认），与 `system:config:*` 权限独立解耦；现有内置管理员初始化播种自动覆盖新权限，普通角色按需授权。
  - **纯 Override-on-Write 与移除默认种子行**：默认值单一真相归属代码注册表。随着各设置迁入注册表，从初始化播种脚本彻底移除原有 6 条受管设置的默认行（`sys.name`、`sys.user.initPasswordMinLength` 及 4 项留存策略），确保空库首次初始化后全部呈现 `default` 态、仅在管理员保存覆盖值后落库、恢复默认时删除覆盖行，且重复执行播种脚本后仍保持 `default` 态不变。
- **首批分组与设置目录**：
  - `general`（基础设置）：
    - `sys.name`：`string`（trim 后 `1..60` 字符），默认 `"TanStack Admin"`，`visibility: "public"`，`readPolicy: "cached-fallback"`，单语言（延续 ADR-0010）。
    - `sys.i18n.defaultLocale`：`enum`（`zh-CN | en-US | ja-JP`），默认 `"zh-CN"`，`visibility: "public"`，`readPolicy: "cached-fallback"`。
    - `sys.i18n.defaultTimezone`：`string`（IANA `isTimeZone` 校验，控件提示 `timezone`），默认 `"Asia/Shanghai"`，`visibility: "public"`，`readPolicy: "cached-fallback"`。
  - `security`（安全策略）：
    - `sys.user.initPasswordMinLength`：`integer`（`8..64`），默认 `8`，`visibility: "public"`，`readPolicy: "cached-fallback"`；沿用既有键名。
  - `retention`（数据留存）：
    - `sys.export.retentionDays`：`integer`（`1..365`），默认 `7`，`visibility: "internal"`，`readPolicy: "cached-fallback"`。
    - `sys.log.auditRetentionDays`：`integer`（`0..3650`），默认 `180`，`visibility: "internal"`，`readPolicy: "strict-db"`。
    - `sys.log.loginRetentionDays`：`integer`（`0..3650`），默认 `90`，`visibility: "internal"`，`readPolicy: "strict-db"`。
    - `sys.log.jobRetentionDays`：`integer`（`0..3650`），默认 `30`，`visibility: "internal"`，`readPolicy: "strict-db"`。
- **后端通用读取器、防旧值回填缓存与 API 契约（`apps/api`、`packages/api-client`）**：
  - **防并发旧值回填的泛型 `SettingsReader`**：
    - 复用 `config:key:*` Redis 命名空间，但为配置缓存引入代际/版本守卫回填机制（读库前捕获代际标识，写入或重置失效时原子递增代际并清理缓存键，回填缓存仅在代际未变化时生效），根治「并发读在写事务提交并删缓存后将旧值写回 Redis」的竞态。
    - `cached-fallback` 策略：走防旧值回填 Redis 缓存（fail-open），行缺失或值非法时在运行态回退代码默认值并标记 `source: "default"`；
    - `strict-db` 策略：绕过 Redis 直查 PostgreSQL，行缺失回退代码默认值（`source: "default"`），行存在但值非法时返回 `{ source: "invalid" }` 维持 fail-safe 语义。
  - **公开端点**：`GET /api/public/settings`（接入公开路由限流，无需认证），仅投影并返回注册表中 `visibility: "public"` 的强类型对象（站点名称、默认 **Locale**、默认 **Time Zone**、密码最小长度等公开设置）。
  - **管理端点与单项 `invalid` 契约**：
    - `GET /api/settings`（需 `system:setting:read`）：按分组返回全部已注册 **System Setting** 的状态项，包含 `source: "default" | "config" | "invalid"`、`defaultValue`、`sensitive`、`configured`、最后更新时间与更新人姓名。当 `source === "invalid"` 时，`value` 为 `null`（绝不导致整组或整接口 `500`），非敏感项附带原始非法文本（`invalidRawValue`）供排障展示，敏感项绝不回显原文。
    - `PATCH /api/settings/{group}`（需 `system:setting:update`）：接受该分组已注册键的**部分字段补丁**（仅包含本次修改/提交的键），整体校验已提交字段后在单 PostgreSQL 事务中锁定并 `UPSERT` 实际变更的键（强制 `isBuiltin: true`、首次插入以注册表规范名填充 `name`），记录单条聚合 **Audit Log**（`before` / `after` 仅含实际变动键），提交后失效受影响缓存；因采用部分补丁语义，组内某一项处于 `invalid` 时仍允许管理员直接提交合法值修复该项或正常保存同组其他字段。
    - `POST /api/settings/{group}/reset`（需 `system:setting:update`）：支持可选 `{ keys?: string[] }`（传键数组恢复指定项，省略恢复整组），校验所有目标键属于该分组后在单事务中删除对应 `sys_configs` 覆盖行（支持直接清除 `invalid` 行），记录单条聚合 **Audit Log**，提交后失效对应缓存。
  - **敏感值读取与脱敏契约（全路径不回显明文）**：
    - `GET /api/settings`：对敏感项始终返回 `sensitive: true`、`value: null`、`configured: boolean`（`invalid` 态亦不回显 `invalidRawValue`）；前端留空保存保持原值不变，输入新值覆盖，恢复默认清除覆盖行。
    - `GET /api/configs`、`GET /api/configs/by-key/{key}` 以及 `POST /api/configs` / `PATCH /api/configs/{id}` 响应：对命中统一敏感谓词（注册表 `sensitive: true` 或 `isSensitiveKey`）的键统一返回脱敏占位（`REDACTED_VALUE`）与 `isSensitive: true` 标记，绝不通过 HTTP 管理接口回显明文；内部运行时执行仍通过 `SettingsReader` / `ConfigValues` 读取真实值。
    - **审计脱敏（成功与失败全覆盖）**：`PATCH /api/settings/{group}`、`POST /api/settings/{group}/reset`、`POST /api/configs` 与 `PATCH /api/configs/{id}` 均启用 fail-closed 审计脱敏，在参数或业务校验抛出 `400` / `409` 前即锁定脱敏指令，确保成功与失败 **Audit Log** 的 `request`、`before`、`after` 零明文泄露。
    - **缓存预览脱敏**：缓存监控的配置预览脱敏函数同步接入统一敏感谓词，识别所有注册表 `sensitive: true` 键（即使键名不含通用敏感词）。
  - **底层 `/api/configs` 统一受管键保护（随首批 `sys.name` 同步上线）**：
    - `POST /api/configs` 若目标 `configKey` 属于注册表，自动强制 `isBuiltin = true` 并执行注册表校验（非法值 `400`、已存在 `409`）；
    - `PATCH /api/configs/{id}` 若目标行属于已注册键，执行注册表校验并禁止改键名（`409`）与取消 `isBuiltin`（`409`）；
    - `PATCH /api/configs/{id}` **禁止将任意自定义键改名到任何已注册 **System Setting** 键名（无论该受管键是否已落库），一律返回 `409 Conflict`**；
    - `DELETE /api/configs/{id}` 若目标键属于注册表（无论数据库历史状态如何），一律拒绝删除（`409`）；
    - `GET /api/configs` 列表项标注是否受 **System Setting** 托管及所属分组标识，供前端展示徽标与跳转；
    - `POST /api/configs/refresh-cache` 同步清理按 key 缓存（含防旧值回填代际递增）与公开设置缓存。
  - 所有路由变更后同步生成 OpenAPI 静态契约（`pnpm openapi:sync`），保证 `pnpm openapi:check` 零漂移。
- **后端消费者打通（`apps/api`）**：
  - **站点名称**：密码重置邮件发送前通过 `SettingsReader` 读取 `sys.name`，动态格式化三语邮件主题；OpenAPI 文档标题与队列看板标题保持静态。
  - **密码最小长度**：保存成功后立即在用户创建、管理员重置密码、Excel 批量导入（含模板说明文案）、**User** 自助改密与密码找回重置 5 条业务路径按新下限执行强校验并返回带 `{min}` 参数的统一验证错误；凭借防旧值回填缓存机制确保并发读取无法回退策略；登录校验保持豁免，自助改密与找回密码的字母+数字复杂度规则保持不变。
  - **全局默认 Locale / Time Zone 与直接移除地区环境变量**：
    - API 请求偏好中间件基于 `SettingsReader` 提供的全局默认 **Locale** 与 **Time Zone** 解析请求偏好（个人 Header / Cookie / 非 **Impersonation** **User** 偏好优先，浏览器 `Accept-Language` 仍高于全局默认 **Locale**，最终兜底代码常量）。
    - **Scheduled Job** Worker 默认 **Locale** 与失败告警邮件每次执行/告警时通过 `SettingsReader` 实时读取在线 **System Setting**，修改后免重启生效；Cron 调度执行基准严格保持 `UTC`。
    - 直接移除 `APP_DEFAULT_LOCALE` 与 `APP_DEFAULT_TIMEZONE` 环境变量定义及其在环境示例、构建任务透传、生产容器编排、前端构建注入与开发规范中的全部引用。
  - **留存策略与取值顺序**：移除原配置读取模块中的硬编码 `retentionSpecs`，改为统一消费注册表中 `retention` 分组定义；严格保持三层取值优先级：**任务 `payload` 显式值（`payload`）> 全局 **System Setting** 有效值（`config`）> 配置行缺失时的代码默认值（`default`）**，其中日志清理任务显式传入 `0` 时（即使全局设置为正数）永久保留并跳过该表，导出清理任务显式传入覆盖天数时同样优先于全局设置；日志留存继续使用 `strict-db` 保持数据库非法值 fail-safe 保护。
- **管理后台集成与界面交互（`apps/admin`）**：
  - **SSR 公开设置引导**：根路由 `beforeLoad` 将 `GET /api/public/settings` 与 `/api/me` 并行请求并注入根上下文，SSR 请求超时或异常时静默降级至代码默认值；将该公开设置作为地区偏好解析的默认回退输入（取代原有环境变量读取）。
  - **匿名首访时区同步修复**：调整前端地区偏好控制器，使无 `admin-timezone` Cookie 的匿名首访者（`!authenticated`）在 SSR 首帧渲染全局默认 **Time Zone** 后，于客户端挂载阶段自动探测浏览器设备 IANA 时区、更新界面状态并写入 `browser:<IANA>` Cookie（不调用 `/api/me/preferences`），同时保留已登录 **User** 同步与 **Impersonation** 隔离语义不变。
  - **品牌与标题统一**：登录页、忘记密码页、重置密码页、桌面侧栏、移动顶栏统一消费根上下文的 `siteName`；引入统一文档标题格式化器，将所有子路由 `<title>` 统一为 `{页面标题} - {站点名称}`（根路由兜底 `{站点名称}`）。
  - **声明驱动 `/system/settings` 页面**：按注册表分组渲染导航/标签页与表单控件（文本、整数、开关、下拉选择以及复用个人偏好模块的 IANA 时区检索下拉），展示 `default` / `config` / `invalid` 状态徽标与修复引导、敏感项占位/已配置状态（留空不改、填入覆盖）、单项恢复默认动作与整组恢复默认二次确认弹窗；保存时仅提交变更字段（不阻断同组未修改的 `invalid` 项），保存或重置成功后刷新设置查询与公开设置上下文并调用 `router.invalidate()`。
  - **密码表单动态化**：创建 **User** 弹窗、管理员重置密码弹窗、修改密码面板与未登录重置密码页均从公开设置读取动态 `passwordMinLength`，同步更新表单校验与三语提示文案。
  - **`/system/configs` 托管标识**：在参数表格中对已注册 **System Setting** 键展示「受系统设置托管」标记与直达 `/system/settings` 对应分组的快捷链接；对敏感配置行以脱敏占位展示。
- **文档站与架构说明同步（`apps/web`、工程规范）**：
  - 更新系统参数与字典文档、部署环境变量文档、异步任务告警文档、认证与偏好文档及后端规范说明，修正既有文档中过时的配置读取方法名并完整说明 **System Setting** 扩展接入与敏感/异常治理契约。

## Testing Decisions

- **测试原则**：严格围绕外部可观察行为断言（HTTP 状态码与响应结构、PostgreSQL 真实行增删改、Redis 缓存命中/代际防旧值回填与失效、**Audit Log** 落盘与成功/失败脱敏、缓存监控预览脱敏、真实邮件主题与 Worker 告警渲染、SSR HTML 首帧输出与客户端挂载状态/DOM/标题变化），不耦合内部私有辅助函数或实现细节。
- **测试接缝（复用全部 3 处既有高层接缝，不新增独立测试框架）**：
  1. **后端高层集成测试接缝（`ApiTestHarness`）**：基于真实 PostgreSQL 与 Redis Testcontainers、完整 Hono 应用请求链路与邮件/Worker 适配器，覆盖：
     - 空库首次初始化无受管设置默认行、`GET /api/settings` 返回 `default` 态、保存写入覆盖行、重置删行且重跑播种仍保持 `default` 态；
     - `GET /api/public/settings` 仅暴露白名单公开字段且对未登录请求可用；
     - `GET /api/settings` 单项 `invalid` 状态表达（不 `500`、非敏感项返回诊断原文、敏感项不回显原文）、`PATCH /api/settings/{group}` 部分补丁原子提交与修复 `invalid` 项不阻断同组其他字段、`POST /api/settings/{group}/reset` 单项/整组恢复默认（含清除 `invalid` 行）及聚合 **Audit Log**；
     - 敏感值完整契约：注册表 `sensitive: true` 键与通用敏感键在 `GET /api/settings`、`GET /api/configs`、`GET /api/configs/by-key/{key}` 及变更响应中均不回显明文；成功（`200`/`201`）与校验/冲突失败（`400`/`409`）的 **Audit Log** 全程脱敏；缓存监控预览脱敏识别注册表 `sensitive: true` 键；
     - `/api/configs` 随首批 `sys.name` 同步生效的受管键保护：新建已注册键强制 `isBuiltin = true` 并校验、编辑锁定与校验、自定义键改名到尚未落库的受管键名返回 `409`、删除已注册键返回 `409`、`refresh-cache` 联动清空缓存；
     - `sys.name` 修改后密码重置邮件主题同步变化；
     - `sys.user.initPasswordMinLength` 保存成功后全部 5 处密码写入（含 Excel 导入与模板说明）立即按新下限校验并返回 `{min}` 本地化错误；并发读取与保存交错时旧值不会写回缓存导致策略回退；调高下限后存量 **User** 原密码仍可登录；
     - `sys.i18n.defaultLocale` 与 `sys.i18n.defaultTimezone` 修改后无偏好 HTTP 请求与后台任务告警邮件免重启即时生效，不覆盖个人显式偏好与浏览器 `Accept-Language`，Cron 调度保持 `UTC`；
     - 4 项留存策略迁入注册表后严格保持 `payload > 全局设置 > 代码默认` 取值顺序（显式覆盖日志任务 `payload: 0` 覆盖正数全局设置、导出任务 `payload` 覆盖全局设置），以及 `strict-db` 非法值 fail-safe 行为零回归。
  2. **共享契约与前端 SSR / UI 行为接缝（Vitest）**：
     - 共享包单元测试覆盖注册表构造不变量（拒绝 `public + sensitive`、重复键拦截、统一敏感键判定、各类型序列化与边界校验）、动态参数化校验文案格式化与三层地区偏好解析；
     - 前端单元/集成测试覆盖 SSR 公开设置加载与异常静默降级、匿名无 Cookie 首访 SSR 使用全局默认时区且客户端挂载后同步浏览器设备时区并写入 `browser:` Cookie、统一 `{页面标题} - {站点名称}` 标题格式、声明驱动表单（含 `invalid` 状态提示与同组正常操作、敏感项留空不改、单项/整组重置）、动态密码最小长度表单校验以及权限路由守卫。
  3. **浏览器全栈验收接缝（Playwright E2E）**：
     - 在真实浏览器全栈环境中验证：管理员在 `/system/settings` 修改站点名称后侧栏、移动顶栏、浏览器标题及登出后的登录页完全一致；恢复默认后全部回到默认；修改密码最小长度在对应表单生效；匿名无 Cookie 首访登录页 SSR 首帧采用全局默认时区且客户端挂载后同步为浏览器设备时区；修改全局默认 **Locale** / **Time Zone** 对全新会话生效且不覆盖个人显式偏好；`/system/configs` 正确显示托管标记并阻止越界或删除。
- **参考先例（Prior Art）**：
  - 后端集成测试沿用既有配置管理、审计脱敏、缓存监控、用户与导入、密码找回、i18n 错误、日志留存清理与任务告警集成测试的组织与断言方式；
  - 前端与共享测试沿用既有生产 SSR、认证引导、地区偏好控制器、账号安全表单与权限 UI 测试套件；
  - 浏览器验收沿用既有核心回归、国际化与个人中心 Playwright E2E 套件。

## Out of Scope

- **站点名称及 **System Setting** 的多语言 **Entity Translation** 翻译**：延续 ADR-0010，本期 `sys.name` 与其他配置值保持单语言文本。
- **站点 Logo 上传、Favicon、版权页脚或主题色配置**：本期聚焦 `sys.name` 与三组核心设置，品牌资产上传留作后续独立扩展项接入同一注册表。
- **完整密码复杂度策略引擎**：本期仅动态化 `sys.user.initPasswordMinLength`，不新增大小写/特殊字符开关、密码过期周期或历史密码不可复用等策略。
- **实时 SSE 广播强制刷新其他在线标签页**：保存后当前操作标签页通过 `router.invalidate()` 即时同步，其他已打开标签页在下次路由重验或刷新时获取最新公开设置。
- **跨 **Tenant** 隔离设置与覆盖继承**：遵循 ADR-0006，单租户阶段保持全局配置，多租户级设置隔离归属后续多租户演进阶段。
- **动态修改已注册设置元数据（在线新建表单字段/分组）**：遵循 ADR-0012，设置结构与校验契约由代码静态拥有。

## Further Notes

- 领域术语已同步沉淀至根目录 `GLOSSARY.md`（收口 **System Config**、新增 **System Setting**）。
- 核心架构权衡已记录于 `docs/adr/0012-code-owned-system-settings-over-system-configs.md`，并已在 ADR-0008 与 ADR-0009 补充回退链及匿名首访时区同步说明。
- 实施阶段按 `.scratch/system-settings/issues/` 中的 6 个垂直切片工单推进：工单 `01` 独立达成「站点名称全链路一致 + 底层受管键保护 + 非法值/敏感值基础设施」首条里程碑，完成后 `02 / 03 / 04` 可并行展开，每个工单均需通过 `pnpm check`（含 `pnpm i18n:check`）、`pnpm openapi:check` 及受影响工作区测试。
