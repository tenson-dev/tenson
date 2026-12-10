# Spec: 后台全栈国际化与用户时区体系（Full-Stack Internationalization & User Time Zone）

**Status:** ready-for-agent
**Depends on:** 01-foundation-and-openapi-pipeline, 02-auth-and-session-governance, 03-org-tree-and-rbac-datascope, 04-system-dictionaries-configs-notices, 05-audit-logs-and-api-security, 06-realtime-sse-and-monitor, 07-async-jobs-and-scheduler, 08-object-storage-and-excel-io, account-center-and-security, log-retention-cleanup
**Related ADRs:** ADR-0001, ADR-0002, ADR-0005, ADR-0006, ADR-0007, ADR-0008, ADR-0009, ADR-0010

## Problem Statement

当前后台管理平台仅支持硬编码简体中文（`zh-CN`）且在时间处理上存在隐式时区耦合，面向跨国团队、海外业务线或外语操作员存在明显体验与协作阻塞：

1. **前后端文案全面硬编码且中英混杂**：管理端界面、导航菜单、表单校验与设计系统组件大量散落硬编码中文及零星英文；后端错误响应在中文业务提示与英文底层错误之间混杂，外发邮件（密码重置、定时任务告警）与 Excel 导入导出均写死中文表头与字典标签。
2. **动态数据缺乏多语言能力**：贯穿全站状态展示、筛选下拉与 Excel 翻译的 **Dictionary** 与 **Dictionary Item** 仅支持单语种标签，导致切换界面语言后仍出现大面积中文状态标签与无法识别的多语种导入表格。
3. **无个人偏好同步与安全隔离**：**User** 既无法在登录前或登录后自由切换 **Locale** 与 **Time Zone** 并跨设备同步，也缺乏在 **Impersonation** 期间保护操作者本地语言/时区不被目标 **User** 覆盖或误改的隔离机制。
4. **跨时区日期展示、筛选与导出不一致**：前端时间展示与日期区间筛选绑定浏览器操作系统时区，而 Excel 导出与文件名写死 `Asia/Shanghai`，跨地区团队按自然日筛选审计/登录/任务日志或导出报表时容易出现跨天偏差。

## Solution

面向后台全栈（管理前端、独立 API 后端、设计系统组件库、共享契约包、数据层及代码脚手架）交付一套无 URL 前缀、偏好驱动、全链路一致的国际化与用户级 **Time Zone** 体系，首批完整支持 **简体中文（`zh-CN`，默认）**、**英文（`en-US`）** 与 **日语（`ja-JP`）** 三种 **Locale**：

1. **无闪烁偏好驱动切换**：保持干净无语言前缀的静态路由，通过 Cookie + 数据库可空偏好（`user.locale`、`user.timezone`）实现登录前与登录后 SSR 首帧精准渲染、跨设备同步及原地热切换，并在 **Impersonation** 期间严格隔离操作者自身偏好。
2. **全栈统一翻译与静态校验闭环**：前后端统一采用无状态 `use-intl` v4 引擎，共享领域词条归口 `@workspace/shared`，管理端按语种懒加载；API 按请求 **Locale** 输出本地化错误、校验、SSE 推送、外发邮件与 Excel 文件，同时保持 OpenAPI 粗粒度 `ErrorCode` 向后兼容与静态 Zod Schema 导出能力。
3. **Medusa 风格动态实体翻译底座**：引入统一多态翻译表 `sys_translations` 与集中式翻译服务，主表保留默认语种原文兜底，首期零侵入接入 **Dictionary** 名称与 **Dictionary Item** 标签（内嵌弹窗编辑、公开查询同时下发投影 `label` 与全量 `labels` 映射、Excel 导入兼容全语种表头与字典标签），为未来业务实体预留零迁移扩展能力。
4. **用户级 Time Zone 全链路协同**：支持「跟随浏览器（`null`）」与显式 IANA **Time Zone** 选择，在时间展示、夏令时安全的日期区间筛选及同步/异步 **Export Job** 中统一生效，同时保持 **Scheduled Job** 的 Cron 调度严格以 `UTC` 为基准不受个人视图偏好干扰。

## User Stories

1. 作为未登录的 **User**，我希望在登录页、忘记密码页与重置密码页的右上角自由切换 **Locale**（`zh-CN` / `en-US` / `ja-JP`），以便用我熟悉的语言完成认证流程。
2. 作为首次访问管理后台的 **User**，我希望在尚未手动设置偏好时系统能根据浏览器 `Accept-Language` 自动归一化匹配受支持的 **Locale**（`zh* -> zh-CN`、`en* -> en-US`、`ja* -> ja-JP`，其余回退 `zh-CN`），以便开箱即用。
3. 作为访问任意后台页面的 **User**，我希望服务端渲染（SSR）首帧输出的 `<html lang>`、页面标题与文案直接与我的当前 **Locale** 一致，不出现先闪中文再切外语的水合错配或闪烁。
4. 作为已登录的 **User**，我希望在顶栏/用户菜单一键切换 **Locale**，无需整页刷新即可原地热更新当前页面文案、导航菜单、字典标签与页面标题，同时保留我当前的路由与表格筛选上下文。
5. 作为跨团队协作的 **User**，我希望后台路由保持无语言前缀的干净路径，当我把一个详情或列表链接发给使用不同 **Locale** 的同事时，对方仍按其自身语言偏好打开该页面，且不影响各自的表格视图偏好存储。
6. 作为已登录的 **User**，我希望在个人中心的「偏好设置」页面集中管理我的 **Locale** 与 **Time Zone**，保存到账户后在另一台电脑或清理浏览器后重新登录仍能自动同步生效。
7. 作为正在执行 **Impersonation** 的 **Super Admin** 或授权管理员，我希望模拟目标 **User** 期间界面与接口始终保持我本人（操作者）的 **Locale** 与 **Time Zone**，不会突然切换成对方的外语界面或异地时区。
8. 作为正在执行 **Impersonation** 的操作者，我希望在模拟期间临时调整语言或时区仅写入我本地浏览器的 Cookie，绝不覆盖或修改目标 **User** 存储在数据库中的个人偏好。
9. 作为已登录的 **User**，我希望表单校验错误与接口业务错误、限流提示、认证失败提示与数据库唯一性冲突提示全部按我当前的 **Locale** 清晰呈现，不再在英文或日文界面中弹出中文报错或晦涩的技术类型提示。
10. 作为使用英文或日文界面的 **User**，我希望被管理员强制踢下线或收到新 **Notice** / **Export Job** 完成的实时推送时，弹窗与轻提示文案以我当前的 **Locale** 显示。
11. 作为点击「忘记密码」的 **User**，我希望收到的密码重置邮件主题与正文使用我发起重置请求时的 **Locale**（及相应时间格式），以便准确理解操作指引与过期时间。
12. 作为系统运维人员，我希望后台无请求上下文触发的 **Scheduled Job** 最终失败告警邮件按部署级默认 **Locale** 与默认 **Time Zone** 发送，以便运维团队收到格式统一的告警通知。
13. 作为后台管理员，我希望在「字典管理」的新建与编辑弹窗中，填写默认中文名称/标签的同时，内嵌填写英文（`en-US`）与日文（`ja-JP`）的 **Entity Translation**，留空项在展示时自动回退至默认中文文本。
14. 作为后台管理员，我希望系统开箱播种的 5 个内置 **Dictionary** 及其 **Dictionary Item** 均已预置完整的中、英、日三语译文，且重复运行初始化播种脚本时只补齐缺失语种键，绝不覆盖我在后台手工修改过的译文。
15. 作为使用英文或日文界面的管理员，我希望在「字典管理」页面输入英文或日文名称关键词时能准确检索到对应 **Dictionary**，且按名称排序时按当前 **Locale** 的有效显示名称排序。
16. 作为已登录的 **User**，我希望切换 **Locale** 时，页面上所有的状态徽章、下拉选项与表格字典筛选器能够零额外请求瞬时切换到对应语种标签。
17. 作为后台管理员，我希望删除某个 **Dictionary** 或 **Dictionary Item** 时，其关联的全部 **Entity Translation** 在同一数据库事务内一并清理，不留下孤儿翻译数据。
18. 作为消费开放 API 的第三方或未来移动端开发者，我希望调用公开字典查询接口时既能直接读取已按请求 **Locale** 投影好的 `label` 字段，也能在需要时读取 `labels` 多语种映射；调用任意受保护接口时通过标准 `Accept-Language` 与 `X-Timezone` 头即可获得本地化响应。
19. 作为使用默认「跟随浏览器」**Time Zone** 的 **User**，我希望无需手动配置，系统自动按我当前设备的 IANA 时区格式化列表与详情时间戳，出差跨时区时自动随设备适配。
20. 作为需要按固定总部时区或 `UTC` 对账的 **User**，我希望在个人中心将 **Time Zone** 显式锁定为任意合法 IANA 时区（如 `Asia/Tokyo`、`America/New_York`、`UTC`），此后全站所有时间展示均按该时区渲染而非跟随本地系统时区。
21. 作为按日期范围查询 **Audit Log**、**Login Log**、**Job Log** 或 **User** 列表的 **User**，我希望选定的起止自然日严格按我当前的 **Time Zone**（含夏令时跳变）换算为精确的 UTC 区间提交检索，查询结果中展示的日期与我勾选的筛选日期完全一致，不出现跨天错位。
22. 作为导出用户列表的 **User**（无论同步流式导出还是异步 **Export Job**），我希望导出的 Excel 文件名、Sheet 名、表头、布尔值、角色分隔符、**Dictionary Item** 标签与时间列均按我发起导出时的 **Locale** 与 **Time Zone** 生成，即使异步任务稍后在后台 Worker 执行也不漂移。
23. 作为批量导入用户的 **User**，我希望按我当前的 **Locale** 下载标准导入模板，且上传填写好的 Excel 时无论模板表头和状态列用的是中文、英文、日文还是原始字段/字典编码，系统都能准确识别解析，并在存在错误行时按我当前 **Locale** 生成错误明细报告。
24. 作为配置 **Scheduled Job** 的运维管理员，我希望无论我个人设置了什么 **Time Zone**，定时任务的 Cron 调度始终以清晰的 `UTC` 基准稳定执行，不会因不同时区的管理员编辑任务而发生隐蔽触发偏移；同时界面在展示「下次执行时间」「未来 5 次触发预览」与 **Job Log** 时间时自动换算为我当前的 **Time Zone** 并在输入旁明示 `UTC` 调度基准。
25. 作为使用设计系统组件（日历、日期选择器、日期时间选择器、确认弹窗、部门树选择器、富文本编辑器与查看器、分页、弹层关闭按钮等）的 **User**，我希望所有界面文案与无障碍标签自动跟随页面语言，不出现写死中文的「处理中...」「展开子部门」或残留英文的「Close」。
26. 作为浏览角色授权树、侧边栏菜单、全局快捷命令（Cmd+K）、审计模块筛选、缓存命名空间监控与 Cron 预设的 **User**，我希望所有代码托管元数据（**Permission** 名称、**Data Scope** 标签、审计模块名、内置任务描述与缓存命名空间说明）全部完整呈现三语译文。
27. 作为审阅历史 **Audit Log**、**Login Log** 与 **Job Log** 的审计员，我希望日志界面的列头、筛选器、模块名与状态标签随 **Locale** 切换，但历史已落库的原始摘要、失败原因与变更快照保持原文不被篡改。
28. 作为仓库维护者与脚手架使用者，我希望使用 Plop 生成新页面或接口时产出的模板默认接入国际化与校验键，且在 `pnpm check` 门禁中自动校验中/英/日三套词条的 Key 集合与 ICU 占位变量 100% 一致，防止漏翻或运行期插值崩溃。

## Implementation Decisions

### 1. 语种集合、包边界与运行时选型（遵循 ADR-0008）

- **受支持语种与归一化**：在 `@workspace/shared` 新增纯零额外运行时依赖的 `./i18n` 子入口，定义受支持 **Locale** 常量 `SUPPORTED_LOCALES = ["zh-CN", "en-US", "ja-JP"]`、`DEFAULT_LOCALE = "zh-CN"`、`resolveLocale(...)`（含 `Accept-Language` 权重解析与语言前缀归一回退 `zh* -> zh-CN`、`en* -> en-US`、`ja* -> ja-JP`）以及基于 `Intl.supportedValuesOf("timeZone")` 的 IANA **Time Zone** 校验工具。
- **单一 i18n 运行时**：将 `use-intl`（v4）与 `@date-fns/tz` 纳入根工作区 `catalog:` 统一管理版本。管理前端通过 React `<IntlProvider>`、`useTranslations` 与 `useFormatter` 消费；独立 API 后端与 BullMQ Worker 通过 `use-intl/core` 的无状态 `createTranslator` 与 `createFormatter` 消费，杜绝全局可变状态与并发请求串语言。
- **词条归属与按需加载（不新增 `packages/i18n` 包）**：
  - `@workspace/shared/i18n` 托管真正跨前后端共享的纯数据三语词条与键定义（**Permission** 目录、**Data Scope** 标签、审计模块标签、`CRON_PRESETS`、共享 Zod/文件/富文本/Excel 校验提示）。
  - 管理前端按业务域拆分子词条文件并在构建期聚合成每个语种一份独立懒加载 chunk（首屏仅加载当前激活语种，热切换时按需加载目标语种）。
  - 独立 API 后端独占服务端专属三语词条（业务/中间件/数据库/Better Auth 错误、邮件模板、Excel 表头与导入说明、内置任务处理器元信息、Redis 命名空间说明、SSE 实时提示），启动期与共享词条合并常驻内存。
- **设计系统零耦合**：`@workspace/ui` 严格不引入 `use-intl` 或业务词条；移除日期/日历原语中硬编码的 `locale = "zh-CN"` 默认值，使其在未显式传参时自动继承 `<html lang>`（经由 `@ui-sdk/core` 的 `pageLocale`），同时清理全部组件与复合区块中的硬编码/不可覆盖文案，统一为内置 `zh-CN`/`en-US`/`ja-JP` 回退标签表与开放 `labels` 覆写属性。

### 2. 双层偏好持久化、解析优先级与 Impersonation 隔离（遵循 ADR-0008、ADR-0009）

- **数据库扩展**：在 `user` 表新增可空 `locale` 列（合法受支持 **Locale** 或 `null`）与可空 `timezone` 列（合法 IANA 标识符或 `null`，`null` 语义为「跟随浏览器时区」），通过 Drizzle 迁移落地并同步更新 Better Auth 扩展字段与 `GET /api/me` 响应契约。
- **个人偏好更新接口**：在 `me` 模块新增受保护的 `PATCH /api/me/preferences` OpenAPI 端点，允许已登录 **User** 局部更新 `locale` 和/或 `timezone`（支持显式置 `null` 恢复跟随浏览器），通过 **Audit Log** 记录变更并同步运行 OpenAPI 静态契约闭环；当当前 **Session** 处于 **Impersonation** 状态时，前端不调用该写接口、后端亦拒绝改写目标 **User** 的偏好列。
- **Cookie 与请求头传递**：管理前端使用 `admin-locale` 与 `admin-timezone` Cookie（沿用现有深浅色偏好的 Cookie + 同构加载模式）保证登录前/后 SSR 首帧零水合错配；当首次访问无 `admin-timezone` Cookie 时 SSR 回退至部署默认 `APP_DEFAULT_TIMEZONE`（默认 `Asia/Shanghai`），客户端在 `user.timezone === null` 时探测浏览器 IANA 时区同步 Cookie。生成客户端与 SSR 代理请求统一透传 `Accept-Language` 与 `X-Timezone` 请求头。
- **权威解析优先级**：
  - **Locale**：显式 `Accept-Language` 请求头 > `admin-locale` Cookie > 非 **Impersonation** 时的 `user.locale` > 浏览器 `Accept-Language` > `DEFAULT_LOCALE`（`zh-CN`）。
  - **Time Zone**：显式 `X-Timezone` 请求头 > `admin-timezone` Cookie > 非 **Impersonation** 时的 `user.timezone` > `APP_DEFAULT_TIMEZONE`（`Asia/Shanghai`）。
  - **Impersonation**：模拟登录全程锁定操作者本地 Cookie 偏好，不切换到目标 **User** 偏好，且切换偏好仅更新本地 Cookie。
- **前端切换体验**：登录页右上角提供语种切换；顶栏/用户菜单提供语种快捷切换；个人中心新增「偏好设置」Tab 统一管理 **Locale** 与 **Time Zone**。切换 **Locale** 时原地加载目标语种 chunk、更新 Cookie 与 `<html lang>`、非模拟态下异步保存 `user.locale`、刷新路由 `head()` 并针对性失效依赖语言的服务端查询缓存（如权限树、缓存命名空间、任务处理器等）。

### 3. API 错误契约、静态 Zod 校验与代码元数据治理（遵循 ADR-0002、ADR-0005、ADR-0008）

- **错误响应契约**：`ErrorResponse` 维持既有 9 个粗粒度 `ErrorCode` 不变，补充可选 `messageKey?: string`（及按需 `messageParams`）；`DomainError` 支持以结构化词条键 + 参数构造，所有服务错误、鉴权/权限/限流/幂等/CAPTCHA/体大小中间件、Better Auth 映射与 PostgreSQL `23505`/`23503` 统一经由请求级 `resolveHttpError(err, locale)` 输出本地化 `message`。
- **静态 Zod Schema 校验闭环**：共享与各模块 Zod Schema 保持静态声明（兼容 OpenAPI 静态导出），面向业务用户的校验规则携带可识别的结构化校验键（与参数）；API 侧在 OpenAPI `defaultHook` 按请求 **Locale** 翻译每个 issue，管理端在表单错误映射层按当前激活 **Locale** 翻译；仅对未显式标注的结构/类型校验错误按语种回退至 Zod v4 内置 `zhCN()` / `en()` / `ja()` locale。
- **共享校验器与内置标识修复**：富文本白名单校验、文件上传元信息校验、Excel 文件校验改由结构化错误码/键驱动按语种翻译；修复日志留存内置定时任务按中文名称识别的耦合，改为基于稳定 `handlerKey` / 标识判定。

### 4. Medusa 风格动态 **Entity Translation** 底座与字典闭环（遵循 ADR-0010）

- **统一多态翻译表**：在 `@workspace/db` 新增 `sys_translations` 表，包含 `id`、`entity_type`、`entity_id`（`text`，兼容数值与文本主键）、`locale`、`translations`（`jsonb`）、`created_at`、`updated_at`，并建立唯一索引 `UNIQUE(entity_type, entity_id, locale)`。主表（`sys_dict_types.name`、`sys_dict_data.label`）继续作为默认语种（`zh-CN`）的强制非空兜底列。
- **集中式翻译服务与守卫不变量**：新增 `translations` 后端模块，维护代码级可翻译实体与字段白名单注册表（首期注册 `dict_type: ["name"]` 与 `dict_item: ["label"]`），集中提供 `applyTranslations`、`listEntityTranslations`、`upsertEntityTranslations` 与事务内 `deleteByEntity`：
  - 写入时严格拒绝或剥离默认语种（`zh-CN`）与空白字符串；某语种下所有字段清空时自动删除对应翻译行；
  - 读取回退使用 `NULLIF(btrim(...), '')` 防止空字符串遮蔽主表默认值；
  - 删除 **Dictionary** 或 **Dictionary Item** 时在同一数据库事务内调用 `deleteByEntity` 清理译文行。
- **字典缓存、搜索、播种与界面维护**：
  - `dict:type:{code}` Redis 缓存回源时一次批量水合全部有效 **Dictionary Item** 及其 **Entity Translation**；公开查询 `GET /api/dictionaries/by-code/{code}` 同时返回按请求 **Locale** 投影的 `label` 与全语种 `labels` 映射，管理端字典展示组件切语言时零重拉瞬时切换。
  - `listTypes` 关键词搜索支持跨语种匹配 `code`、主表 `name` 及 `sys_translations` 中已翻译名称，按名称排序依据当前 **Locale** 解析后的有效显示名排序。
  - 字典管理 CRUD 接口与前端字典/字典项弹窗内嵌支持维护 `en-US` 与 `ja-JP` 译文，写操作纳入 **Audit Log** Diff；核心初始化播种脚本为 5 个内置 **Dictionary** 及其全部 **Dictionary Item** 幂等补齐 `en-US` 与 `ja-JP` 译文（不覆盖管理员既有手工改动）。

### 5. 全链路 **Time Zone** 换算、外发邮件与 Excel / Export Job（遵循 ADR-0009）

- **前端格式化与 DST 安全筛选**：管理端统一封装基于当前 `(locale, timezone)` 的日期/时间/相对时长/数字/文件大小格式化器（彻底移除裸 `.toLocaleString()` 与写死的 `zhCN` / `"zh-CN"`）；日期区间筛选通过 `@date-fns/tz`（`TZDate`）在当前有效 **Time Zone** 下计算 `startOfDay` / `endOfDay` 并转成 UTC ISO 时间戳提交后端。
- **外发邮件**：密码重置邮件基于触发请求的 `(locale, timezone)` 渲染三语主题与正文；**Scheduled Job** 失败告警邮件基于部署环境变量 `APP_DEFAULT_LOCALE`（默认 `zh-CN`）与 `APP_DEFAULT_TIMEZONE`（默认 `Asia/Shanghai`）渲染。
- **Excel 导入导出与 Export Job**：
  - 同步导出使用请求有效 `(locale, timezone)`；异步 **Export Job** 在入队任务载荷中固化触发时的 `(locale, timezone)`，用于三语文件名、Sheet 名、表头、布尔文本（`是/否`、`Yes/No`、`はい/いいえ`）、连接符（`、` / `, `）、字典标签与目标时区时间格式化。
  - 导入模板按当前请求 **Locale** 生成三语表头与填写说明；导入解析器识别全部受支持语种的表头（含必填标记归一化与原始字段名）及全部语种的 **Dictionary Item** 标签或原始 `value`，校验错误报告按请求 **Locale** 生成。
- **Scheduled Job 调度边界**：Cron 表达式解析与 BullMQ 调度继续固定以 `UTC` 执行；前端任务编辑与列表界面明示 `UTC` 调度基准，同时将下次运行时间、未来 5 次预览与 **Job Log** 起止时间换算为用户当前 **Time Zone** 展示。

### 6. 脚手架、文档同步与 CI 门禁

- **Plop 脚手架**：更新后端与管理端代码生成模板，默认生成使用 `useTranslations` 与结构化校验键的代码。
- **词条一致性门禁**：在 `pnpm check` 流水线中接入词条静态检查，强制校验共享层、管理端与 API 端所有 `zh-CN` / `en-US` / `ja-JP` 词条的 Key 集合完全一致、ICU 占位变量完全匹配、无空值翻译，并与 TypeScript 严格键类型检查互补。
- **工程与站点文档同步**：更新受影响工作区规范文档与 `apps/web` 文档站中的国际化与时区架构说明（不改动 `apps/web` 本身的单语种静态站点形态）。

## Testing Decisions

- **测试原则**：严格验证外部可观察行为（HTTP 状态码与本地化 JSON 响应、HTML 渲染输出与 `<html lang>`、真实 PostgreSQL 与 Redis 落盘/缓存状态、Excel 工作簿真实表头与单元格内容、邮件发送器收到的主题与正文、真实浏览器交互与刷新后持久化状态），不测试私有辅助实现细节。
- **主测试接缝（端到端：Playwright Chromium E2E）**：
  - 既有回归套件在配置层显式锁定 `locale: "zh-CN"` 与 `timezoneId: "Asia/Shanghai"`，避免在英文 CI Runner 上因自动探测 `Accept-Language` 导致现有中文回归断言漂移。
  - 新增独立轻量国际化 E2E 冒烟套件，在真实浏览器与全栈服务下验证：登录页在 `zh-CN` / `en-US` / `ja-JP` 间切换及刷新后 SSR 首帧零闪烁；已登录 **User** 在个人中心保存 **Locale** 与 **Time Zone** 并跨刷新/重新登录生效；**Impersonation** 期间保持操作者自身语言与时区且切换时不改写目标 **User** 偏好；切语种后字典状态标签瞬时切换与 API 校验/业务错误正确本地化；切换 **Time Zone** 后时间展示与自然日范围筛选联动准确。
- **后端高层集成接缝（复用 `ApiTestHarness`：真实 PostgreSQL 17 + Redis 7 Testcontainers + Hono `app.request()` + BullMQ Worker）**：
  - 覆盖偏好解析优先级、`GET /api/me`、`PATCH /api/me/preferences` 与 **Impersonation** 写拦截；
  - 覆盖三语 `resolveHttpError`、静态 Zod `defaultHook` 与 Better Auth / PG 约束错误响应；
  - 覆盖 `sys_translations` 读写、默认语种拒绝、空白字符串自动剥离与空行清理、事务内删除实体无孤儿翻译、Redis `dict:type:{code}` 缓存与公开字典投影 `label` + `labels` 返回、以及 `listTypes` 跨语种搜索与排序；
  - 覆盖三语密码重置邮件与系统默认语言 **Scheduled Job** 告警邮件；
  - 覆盖同步与异步 **Export Job** 按固化 `(locale, timezone)` 输出三语 Excel、以及导入器跨中/英/日表头与字典标签的完整解析与错误报告输出。
- **前端与共享契约接缝（复用既有 Vitest 套件 + `pnpm check`）**：
  - `@workspace/shared/i18n` 语言归一化、权重解析、IANA 时区校验与校验键测试；
  - 管理端 `@date-fns/tz` 跨时区与夏令时日期边界测试、SSR `renderToStaticMarkup` 验证 `<html lang>` 与 `@workspace/ui` 内置三语默认及 `labels` 覆写契约；
  - `pnpm check` 词条一致性脚本单测与全仓校验门禁。
- **参考先例（Prior Art）**：
  - 后端集成测试沿用既有字典、账户中心、导出清理、定时任务告警与用户导入导出集成测试套件模式。
  - 前端 Cookie 偏好、日期组件与表格 SSR 测试沿用既有 `color-scheme`、`date-components` 与 `server-data-table` 单元测试模式。
  - E2E 多账号登录、**Impersonation** 与页面刷新持久化验证沿用既有个人中心与表格视图偏好 E2E 套件模式。

## Out of Scope

- **`apps/web` 文档站双语/多语种化**：遵循 ADR-0007，文档站的 Fumadocs MDX 多语言目录与 URL 前缀路由作为独立项目分期推进，仅保持语种标签规范一致。
- **RTL（从右到左）语种翻译与布局验收**：首期仅覆盖 LTR 语种（`zh-CN` / `en-US` / `ja-JP`），仅保留 `@workspace/ui` 既有逻辑 CSS 属性与 `<html dir>` 扩展位。
- **非字典动态实体的数据库多语言化**：首期不为 **Department**、**Role**、**User**、**Notice**、**System Config** 新增多语言翻译接入，也不建设独立的全局「翻译管理中心」一级页面（预留 `sys_translations` 底座待后续接入 3 个以上实体时扩展）。
- **历史日志内容回溯翻译**：**Audit Log**、**Login Log** 与 **Job Log** 中已持久化的摘要、失败原因与 Diff 载荷保持原始文本不回溯转换。
- **任务级自定义 Cron 时区**：首期不为 `sys_jobs` 新增单任务级 `timezone` 列，**Scheduled Job** 统一保持 `UTC` 调度基准。
- **多租户隔离改造**：遵循 ADR-0006，单租户阶段不向 `sys_translations` 引入 `organization_id` 或 RLS，留待多租户演进阶段统一接入。

## Further Notes

- 领域术语已同步沉淀至根目录 `GLOSSARY.md`（**Locale**、**Time Zone**、**Entity Translation**），关键不可逆架构决策已沉淀至 `ADR-0008`、`ADR-0009` 与 `ADR-0010`。
- `@workspace/ui` 的 `DataTable` 与 `RichTextEditor` 既已内建中、英、日三语词典，本次可将 `DateTimePicker` 及其他所有原语与复合区块统一对齐到同等三语覆盖度。
- 鉴于管理前端涉及约 60 个页面的大面积文案迁移，拆分为独立工作区基础主干 + 按业务模块分批迁移的 expand-contract 工单，确保每张工单交付后 `pnpm check`、OpenAPI 零漂移校验与受影响测试套件均保持全绿。
