# `apps/admin` 后台前端编码与边界规范

## 客户端与服务端硬边界

- **唯一数据入口**：认证与业务请求均使用 `@tenson/api-client` 的静态客户端。登录和登出调用 Hono OpenAPI 路由，`adminAuth.getBootstrap()`（`src/lib/auth/auth-bootstrap.ts`）读取当前 **Session** 与 **Authorization Snapshot**。认证引导在静态客户端上校验响应，只在 SSR 分支读取请求头，并将 API 返回的续期 Cookie 追加到页面响应。受保护路由区分未认证响应与服务异常。
- **服务端职责** 凭证派生与 **Session** 持久化归 API。文件直传按预签名地址上传，业务请求继续走生成客户端。

## UI 与文案规范

- **原语优先** 表单与表格使用 `@tenson/ui`。组件选型、必填标识、表格操作列和无障碍约定见 `packages/ui/AGENTS.md`。
- **业务文案去技术实现化**：面向业务操作者的表单标签、说明、提示与弹窗文案不暴露底层加密算法（如 `AES-256-GCM`）、存储引擎/扩展（如 `PostgreSQL`、`ltree`、`Redis`）、队列/推送协议（如 `BullMQ`、`SSE`）或内部缓存 Key（如 `dict:type:*`）；仅在本身面向运维的监控页面（如缓存监控、健康检查状态）或行业标准输入格式（如 `Cron 表达式`）中保留对应技术名词。
- **页面拆分** `src/routes/_dashboard/` 保留路由声明、权限守卫和页面组合。Outbound Webhook 的订阅、投递、重放与列定义放在 `src/components/system/webhooks/`，服务器和缓存监控面板分别放在 `src/components/monitor/server/` 与 `src/components/monitor/cache/`。
- **单页信息避免冗余展示**：同一页面（含顶部摘要栏、状态概览条、Tab 面板与正文卡片）中，相同实体的属性、状态或只读元数据只保留一处最合适的位置展示；新增头部摘要或重构布局时，必须同步移除或合并正文中已被覆盖的重复卡片与字段，不在只读展示与摘要区之间堆砌重复信息。

## Agent-Ready UI

- `src` 禁止直接写 `<input>`、`<textarea>`、`<select>`。使用 `@tenson/ui` 和绑定字段，按原语契约处理 `onValueChange`。控件名与可见文字一致，同一分组内可唯一定位。表格的 `createActionsColumn` 必须提供 `rowLabel` 或 `triggerLabel`，有内联操作时用 `rowLabel` 一并区分行。重名或名称相近的记录使用可公开的稳定标识，树节点和展开按钮也要区分。会话标识、操作句柄不得暴露，用同屏行号区分，刷新后重新获取快照。
- 明文凭证、一次性秘密和审计解密后的个人信息展示区加 `data-agent-hidden`。接收秘密的非密码输入加 `data-agent-secret`。高影响操作在实际执行的控件上用 `data-agent-confirm` 描述与按钮文字不同的本地化后果。`ConfirmActionDialog` 和 `ConfirmDialog` 默认启用 `agentConfirm`，普通样式也适用。保持服务端 **Permission** 与 **Data Scope** 检查。
- 按 [admin-ui-verify](../../.agents/skills/admin-ui-verify/SKILL.md) 依次验证快照、动作和浏览器表现。仅开发模式的客户端且 `VITE_ENABLE_WEBMCP=true` 时允许加载 `window.__tensonAgent` 和 WebMCP，二者均拒绝带确认标记的动作。生产业务操作由服务端 `defineAgentTool` 处理，禁止在页面另建桥接。

## 国际化与时间展示

- 可见业务文案使用 `useTranslations`，路由 `head()` 使用 `createAdminTranslator`。按模块在 `src/i18n/messages/<Locale>/` 维护三语词条与各自的 `index.ts`，共享词条只导入对应语种的入口。
- 表单规则用 `validationMessage` 声明结构化问题，由绑定字段按当前 **Locale** 展示。使用 `DictTag`、`DictSelect` 与 `DataTableDictionaryFilter` 根据当前 **Locale** 投影字典译文。
- 用 `useAdminDateTime`、`useAdminFormat` 展示日期、数字、时长和文件大小。日期筛选复用 `LogDateRangeFilter`，按有效 **Time Zone** 换算自然日的 UTC 起止点。
- 客户端地区偏好集中由 `createRegionalPreferencesController` 管理，并由 `AdminPreferencesProvider` 接入浏览器 Cookie、词条加载与查询失效。普通 **Session** 通过 `PATCH /api/me/preferences` 局部更新，**Impersonation** 中只更新操作者的 Cookie。SSR 与客户端首帧使用相同的地区偏好。服务端本地化 GET 查询统一登记在 `INVALIDATE_SCOPES.locale`，由客户端自动注入当前请求头。普通接口与文件传输统一经 `src/lib/api/api-error.ts` 展开服务端字段错误。

## 共享抽象复用清单（先复用再新建）

- **生态选型** 表单用 `@tanstack/react-form` 和 Zod，轻提示用 `@tenson/ui/components/toast`，图表用 `@tenson/ui/blocks/chart`。日期用 `date-fns`，SSE 用 `@microsoft/fetch-event-source`，Turnstile 用 `@marsidev/react-turnstile`，路由激活态用 `activeProps`，全局快捷键用 `@ui-sdk/react/shortcuts`。
- **查询失败横幅与分页列表壳**：服务端分页列表统一使用 `<AdminPage>` + `<ServerDataTable>`（`src/components/table/server-data-table.tsx`，内建强制 `<QueryErrorAlert>`、稳定空数组兜底与手动分页/排序），非分页页面使用 `<QueryErrorAlert>`（`src/components/feedback/query-error-alert.tsx`），不在页面手写重复的 `bg-destructive/5` 重试条。
- **写操作、刷新容错、确认弹窗与表单弹窗**：写操作使用 `useApiAction`（`src/lib/api/api-action.ts`）搭配 OpenAPI 类型安全的 `INVALIDATE_SCOPES`（`src/lib/api/query-keys.ts`），HTTP `200`/`202` 成功后的 `invalidateQueries` 单独容错避免将刷新异常误报为业务失败；危险确认操作使用 `useConfirmAction` + `<ConfirmActionDialog>`（`src/lib/hooks/confirm-action.ts`、`src/components/feedback/confirm-action-dialog.tsx`）；表单与导入弹窗统一使用 `<FormDialog>`（`src/components/form/form-dialog.tsx`）或外层 `if (!open) return null` 门控挂载内部 Body，不在父页面堆叠 `key=` 强制重挂载。
- **绑定表单字段** `src/components/form/admin-form/index.tsx` 统一注册并导出表单能力，同目录的 `context.ts` 创建共享上下文，`control.tsx` 负责字段绑定，`form-containers.tsx` 封装表单、弹窗与侧栏。消费端从 `components/form/admin-form` 导入，用 `useAdminForm` 和 `form.AppField` 绑定常用控件，用 `field.Control` 组合权限树等自定义控件。字段统一负责标签、描述、失焦及错误联动。`form.Dialog` 跟随 TanStack Form 的提交状态，`useDialogFormAction` 在写入成功后关闭弹窗。
- **数据字典展示与筛选**：动态字典统一使用 `DictTag`、`DictSelect`（`src/components/table/dict-tag.tsx`）和 `DataTableDictionaryFilter`（`src/components/table/data-table-dictionary-filter.tsx`）。
- **权限守卫**：路由 `beforeLoad` 使用 `requirePermission(...)`（`src/lib/auth/authz.tsx`），页面操作按钮使用 `<Can>`（`src/components/auth/can.tsx`），表格操作列结合 `useHasPermission` 传入 `hidden`。
- **表格 URL 查询参数**：使用 `defineTableSearch`（`src/lib/table/table-search.ts`）解析分页、排序、筛选与 `toQuery`/`query` 投影参数。
- 非分页表格通过 `AdminDataTable` 使用与 `ServerDataTable` 相同的视图存储。默认以静态路由 `pathname` 为表格标识，同一路由包含多张表格时为各表传入稳定且唯一的 `preferenceKey`。可传 `persistPreferences={false}` 关闭持久化。
- `AdminDataTable` 在挂载后按 **User** 和表格标识读取版本化视图，并在共享 `DataTable` 提交稳定快照时保存。SSR 与客户端首帧使用默认视图，恢复后的列对齐由 UI 包负责。重置清除对应记录，**Impersonation** 期间的调整与重置仅作用于当前表格的内存状态。

## 测试边界

- 复用 `tests/support/agent-route-harness.tsx` 和 `agent-confirmation.ts` 渲染真实路由，核对 `snapshot()` 命名完整性、重名与漏项。用 `act()` 验证查询和提交的实际请求。危险操作先核对具体后果与拒绝后无写入，再在隔离测试中显式批准同一步，断言只影响指定记录一次。

- `tests/architecture/source.test.ts` 除守卫认证边界与 `GLOSSARY.md` 术语外，同时以 AST 强制校验表格工具栏禁止使用 `<Select>`（必须走 `DataTableFacetedFilter` / `DataTableDictionaryFilter`）、同路由多表必须传唯一 `preferenceKey` 以及 `<Checkbox>` 必须绑定 `id`。
- 在 `tests/components` 按业务主题验证表单绑定、`ServerDataTable`、`DictTag` 和 `LogDateRangeFilter` 等消费端行为。一个模块同时覆盖交互与 SSR 时，在该模块目录内分文件验证。通用控件、跨控件 **Locale** 与无障碍行为由 `packages/ui` 验证。
- `tests/lib` 验证请求、状态、**Permission** 守卫与按 **User** 持久化表格视图等规则，`tests/i18n` 验证词条和地区偏好。真实浏览器刷新与重新登录后的视图恢复由 `e2e/table-view-preferences.spec.ts` 验证，可在同源服务就绪后执行 `pnpm test:e2e e2e/table-view-preferences.spec.ts`。
- 共用的测试准备逻辑归入 `tests/support`。Vitest 默认使用 Node，DOM 交互测试在文件顶部标明 `// @vitest-environment happy-dom`。
- `tests/server` 使用临时静态资源验证请求、缓存和关闭流程。`tests/build` 读取当前构建的 `dist/client` 并通过 `server.mjs` 启动 `dist/server/server.js`。缺少客户端脚本或 SSR 入口时，构建检查失败。

## 完成标准

- **局部 UI / 单组件改动**：仅运行关联测试文件（`pnpm --filter @tenson/admin test <path>`）与 `pnpm --filter @tenson/admin typecheck`（纯样式/尺寸微调可仅做改动文件 lint 与 typecheck），不跑全量单测。
- **共享抽象、路由/权限逻辑改动或提交前验证**：运行 `pnpm --filter @tenson/admin test` 验证组件、术语和服务器行为。
- **生产包验证（按需）**：先执行 `pnpm build --filter=@tenson/admin`，再执行 `pnpm --filter @tenson/admin test:build`。
