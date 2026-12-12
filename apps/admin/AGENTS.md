# `apps/admin` 后台前端编码与边界规范

## 客户端与服务端硬边界

- **唯一数据入口**：认证与业务请求均使用 `@workspace/api-client` 的静态客户端。登录和登出调用 Hono OpenAPI 路由，`adminAuth.getBootstrap()`（`src/lib/auth-bootstrap.ts`）读取当前 **Session** 与 **Authorization Snapshot**。认证引导在静态客户端上校验响应，只在 SSR 分支读取请求头，并将 API 返回的续期 Cookie 追加到页面响应。受保护路由区分未认证响应与服务异常。
- **前端依赖边界**：认证、凭证派生与 **Session** 持久化由 `apps/api` 负责。后台禁止导入 `@workspace/db`、`drizzle-orm`、`pg`、`ioredis` 或指向 `apps/api` / `packages/db` 的相对路径。`tests/architecture/source.test.ts` 检查源码与服务器入口，仓库根目录的 `tests/architecture/dependencies.test.ts` 检查依赖声明。

## UI 与文案规范

- **原语优先**：生产 `apps/admin/src` 中的表单与表格统一使用 `@workspace/ui` 原语（原生表单/表格标签已在 `oxlint.config.ts` 中由 `react/forbid-elements` 硬禁）；组件选型、圆角阶梯、必填 `*` 标识、`ScrollArea`、日期范围、表格操作列与无障碍约定以 `packages/ui/AGENTS.md`「消费端使用规范」为准。
- **业务文案去技术实现化**：面向业务操作者的表单标签、说明、提示与弹窗文案不暴露底层加密算法（如 `AES-256-GCM`）、存储引擎/扩展（如 `PostgreSQL`、`ltree`、`Redis`）、队列/推送协议（如 `BullMQ`、`SSE`）或内部缓存 Key（如 `dict:type:*`）；仅在本身面向运维的监控页面（如缓存监控、健康检查状态）或行业标准输入格式（如 `Cron 表达式`）中保留对应技术名词。

## 国际化与时间展示

- 可见业务文案使用 `useTranslations`，路由 `head()` 使用 `createAdminTranslator`。按模块在 `src/i18n/messages/<Locale>/` 维护三语词条与各自的 `index.ts`，共享词条只导入对应语种的入口。
- 表单规则用 `validationMessage` 声明结构化问题，由绑定字段按当前 **Locale** 展示。使用 `DictTag`、`DictSelect` 与 `DataTableDictionaryFilter` 根据当前 **Locale** 投影字典译文。
- 用 `useAdminDateTime`、`useAdminFormat` 展示日期、数字、时长和文件大小。日期筛选复用 `LogDateRangeFilter`，按有效 **Time Zone** 换算自然日的 UTC 起止点。
- 客户端地区偏好集中由 `createRegionalPreferencesController` 管理，并由 `AdminPreferencesProvider` 接入浏览器 Cookie、词条加载与查询失效。普通 **Session** 通过 `PATCH /api/me/preferences` 局部更新，**Impersonation** 中只更新操作者的 Cookie。SSR 与客户端首帧使用相同的地区偏好。服务端本地化 GET 查询统一登记在 `INVALIDATE_SCOPES.locale`，由客户端自动注入当前请求头。普通接口与文件传输统一经 `src/lib/api-error.ts` 展开服务端字段错误。

## 共享抽象复用清单（先复用再新建）

- **单栈生态选型（禁止同类库并存）**：表单统一使用 `@tanstack/react-form` + `zod`（搭配 `src/components/admin-form.tsx`）；轻提示统一使用 `@workspace/ui/components/toast`（`oxlint` 已硬禁 `sonner`）；日期格式化统一使用 `date-fns`；图表统一使用 `@workspace/ui/blocks/chart`（ECharts，`oxlint` 已硬禁 `recharts`）；SSE 订阅使用 `@microsoft/fetch-event-source`；Turnstile 使用 `@marsidev/react-turnstile`；路由激活态使用 TanStack Router `activeProps`；全局快捷键使用 `@ui-sdk/react/shortcuts`。
- **查询失败横幅与分页列表壳**：服务端分页列表统一使用 `<AdminPage>` + `<ServerDataTable>`（`src/components/server-data-table.tsx`，内建强制 `<QueryErrorAlert>`、稳定空数组兜底与手动分页/排序），非分页页面使用 `<QueryErrorAlert>`（`src/components/query-error-alert.tsx`），不在页面手写重复的 `bg-destructive/5` 重试条。
- **写操作、刷新容错、确认弹窗与表单弹窗**：写操作使用 `useApiAction`（`src/lib/api-action.ts`）搭配 OpenAPI 类型安全的 `INVALIDATE_SCOPES`（`src/lib/query-keys.ts`），HTTP `200`/`202` 成功后的 `invalidateQueries` 单独容错避免将刷新异常误报为业务失败；危险确认操作使用 `useConfirmAction` + `<ConfirmActionDialog>`（`src/lib/confirm-action.ts`、`src/components/confirm-action-dialog.tsx`）；表单与导入弹窗统一使用 `<FormDialog>`（`src/components/form-dialog.tsx`）或外层 `if (!open) return null` 门控挂载内部 Body，不在父页面堆叠 `key=` 强制重挂载。
- **绑定表单字段**：用 `useAdminForm` 和 `form.AppField` 绑定常用控件，用 `field.Control` 组合权限树等自定义控件。字段统一负责标签、描述、失焦及错误联动。`form.Dialog` 跟随 TanStack Form 的提交状态，`useDialogFormAction` 在写入成功后关闭弹窗。
- **数据字典展示与筛选**：动态字典统一使用 `DictTag`、`DictSelect`（`src/components/dict-tag.tsx`）和 `DataTableDictionaryFilter`（`src/components/data-table-dictionary-filter.tsx`）。
- **权限守卫**：路由 `beforeLoad` 使用 `requirePermission(...)`（`src/lib/authz.tsx`），页面操作按钮使用 `<Can>`（`src/components/can.tsx`），表格操作列结合 `useHasPermission` 传入 `hidden`。
- **表格 URL 查询参数**：使用 `defineTableSearch`（`src/lib/table-search.ts`）解析分页、排序、筛选与 `toQuery`/`query` 投影参数。
- 非分页表格通过 `AdminDataTable` 使用与 `ServerDataTable` 相同的视图存储。默认以静态路由 `pathname` 为表格标识，同一路由包含多张表格时为各表传入稳定且唯一的 `preferenceKey`。可传 `persistPreferences={false}` 关闭持久化。
- `AdminDataTable` 在挂载后按 **User** 和表格标识读取版本化视图，并在共享 `DataTable` 提交稳定快照时保存。SSR 与客户端首帧使用默认视图，恢复后的列对齐由 UI 包负责。重置清除对应记录，**Impersonation** 期间的调整与重置仅作用于当前表格的内存状态。

## 测试边界

- 在 `tests/components` 按业务主题验证表单绑定、`ServerDataTable`、`DictTag` 和 `LogDateRangeFilter` 等消费端行为。一个模块同时覆盖交互与 SSR 时，在该模块目录内分文件验证。通用控件、跨控件 **Locale** 与无障碍行为由 `packages/ui` 验证。
- `tests/lib` 验证请求、状态、**Permission** 守卫与按 **User** 持久化表格视图等规则，`tests/i18n` 验证词条和地区偏好。真实浏览器刷新与重新登录后的视图恢复由 `e2e/table-view-preferences.spec.ts` 验证，可在同源服务就绪后执行 `pnpm test:e2e e2e/table-view-preferences.spec.ts`。
- 测试通过 `@/` 引用 `src` 的业务模块，多个场景复用的准备逻辑归入 `tests/support`。Vitest 默认使用 Node，依赖 DOM 的交互测试在文件顶部标明 `// @vitest-environment happy-dom`。
- `tests/server` 使用临时静态资源验证请求、缓存和关闭流程。`tests/build` 读取当前构建的 `dist/client` 并通过 `server.mjs` 启动 `dist/server/server.js`。缺少客户端脚本或 SSR 入口时，构建检查失败。

## 完成标准

- `rg -n "<(input|select|textarea|table)\b" apps/admin/src` 在生产 JSX 中零命中。
- `./node_modules/.bin/oxlint --type-aware apps/admin/src apps/admin/tests` 零警告零错误，且 `./node_modules/.bin/tsc -p apps/admin/tsconfig.json --noEmit` 通过。
- `pnpm --filter admin test` 运行普通组，包含后台源码、术语与服务器检查，无需构建。修改依赖或跨包边界时，从仓库根目录执行 `pnpm exec vitest run tests/architecture`。
- 验证生产包时，先执行 `pnpm build --filter=admin`，再执行 `pnpm --filter admin test:build`。
