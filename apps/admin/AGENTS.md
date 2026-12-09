# `apps/admin` 后台前端编码与边界规范

## 客户端与服务端硬边界

- **唯一数据入口**：所有业务接口读写走 `$api`（`src/lib/api.ts`，基于 `@workspace/api-client`），认证操作走 `@workspace/auth/client` 与 `adminAuth.getBootstrap()`（`src/lib/auth-bootstrap.ts`）。
- **零服务端泄漏**：禁止导入 `@workspace/db`、`@workspace/auth/server`、`drizzle-orm`、`better-auth`（`better-auth/client` 与 `better-auth/react` 除外）、`pg`、`ioredis` 或指向 `apps/api` / `packages/db` 的相对路径；该边界由 `src/lib/architecture-boundary.test.ts`（含构建产物扫描）自动守卫。

## 原语优先（Primitive-first UI）

- **零原生表单与表格控件**：生产 `apps/admin/src` 中的所有表单与数据表格统一使用 `@workspace/ui` 原语——`Input`、`PasswordInput`、`NumberInput`、`Textarea`、`Checkbox`、`Select`、`DatePicker`、`DataTable`、`Table`、`Dialog`、`Progress`、`Separator`；原生 `<input>` / `<select>` / `<textarea>` / `<table>`（含 `thead`/`tbody`/`tfoot`/`tr`/`th`/`td`）/`<dialog>` / `<progress>` / `<hr>` 已在 `oxlint.config.ts` 中通过 `react/forbid-elements` 硬禁（`error`）。
- **表格操作列规范**：`<DataTable>` 页面统一使用 `createActionsColumn`（含条件占位文本时传入 `emptyContent`），基础 `<Table>` 页面使用 `DataTableRowActions`；统一采用高频操作外露（`maxInline` 1–2）+ 次要/危险操作（`destructive: true`）折叠进 `⋯` 下拉菜单，权限过滤结合 `useHasPermission` 传入 `hidden`，禁止在操作列平铺多颗独立 `<Button>`。
- **标准日期范围**：日期区间筛选直接使用 `<DatePicker mode="range" months={2} clearable />`（如 `src/components/logs/log-date-range-filter.tsx`），禁止拼接两个单日期输入框。
- **圆角一致性**：直接使用 `@workspace/ui` 默认圆角阶梯（控件 `rounded-lg`，卡片/浮层容器 `rounded-xl`，状态徽章 `rounded-full`），不在调用处重复覆写 `rounded-lg`，禁止使用 `rounded-2xl` / `rounded-3xl` / `rounded-4xl`。
- **无障碍绑定**：每个 `@workspace/ui` `Checkbox` 显式传入 `id`，外层 `<label>` 配对 `htmlFor`，满足 `jsx-a11y(label-has-associated-control)`；仅含按钮或进度条的 `TableCell` 保留 `aria-label`；禁止嵌套交互元素（导航样式按钮用 `<Link className={buttonVariants(...)}>`，不用 `<Link><Button>`）。
- **Select SSR 标签解析**：使用 `@workspace/ui/components/select` 时，向 `<Select items={...}>` 传入可变数组 `Array<{ value, label }>`，确保 SSR 与弹层未打开时 `<SelectValue>` 正确显示选中标签。
- **表单必填标识统一**：所有表单必填项统一使用 `<FieldLabel required>` 或 `<FieldTitle required>`（在标签右侧渲染统一红色 `*`），禁止在标签文本中手写 `*` 或 `（必选）`。
- **业务文案去技术实现化**：面向业务操作者的表单标签、说明、提示与弹窗文案不暴露底层加密算法（如 `AES-256-GCM`）、存储引擎/扩展（如 `PostgreSQL`、`ltree`、`Redis`）、队列/推送协议（如 `BullMQ`、`SSE`）或内部缓存 Key（如 `dict:type:*`）；仅在本身面向运维的监控页面（如缓存监控、健康检查状态）或行业标准输入格式（如 `Cron 表达式`）中保留对应技术名词。

## 共享抽象复用清单（先复用再新建）

- **单栈生态选型（禁止同类库并存）**：表单统一使用 `@tanstack/react-form` + `zod`（搭配 `src/lib/form.ts`）；轻提示统一使用 `@workspace/ui/components/toast`（`oxlint` 已硬禁 `sonner`）；日期格式化统一使用 `date-fns`；图表统一使用 `@workspace/ui/blocks/chart`（ECharts，`oxlint` 已硬禁 `recharts`）；SSE 订阅使用 `@microsoft/fetch-event-source`；Turnstile 使用 `@marsidev/react-turnstile`；路由激活态使用 TanStack Router `activeProps`；全局快捷键使用 `@ui-sdk/react/shortcuts`。
- **查询失败横幅与分页列表壳**：服务端分页列表统一使用 `<AdminPage>` + `<ServerDataTable>`（`src/components/server-data-table.tsx`，内建强制 `<QueryErrorAlert>`、稳定空数组兜底与手动分页/排序），非分页页面使用 `<QueryErrorAlert>`（`src/components/query-error-alert.tsx`），禁止在页面手写重复的 `bg-destructive/5` 重试条。
- **写操作、刷新容错、确认弹窗与表单弹窗**：写操作使用 `useApiAction`（`src/lib/api-action.ts`）搭配 OpenAPI 类型安全的 `INVALIDATE_SCOPES`（`src/lib/query-keys.ts`），HTTP `200`/`202` 成功后的 `invalidateQueries` 单独容错避免将刷新异常误报为业务失败；危险确认操作使用 `useConfirmAction` + `<ConfirmActionDialog>`（`src/lib/confirm-action.ts`、`src/components/confirm-action-dialog.tsx`）；表单与导入弹窗统一使用 `<FormDialog>`（`src/components/form-dialog.tsx`）或外层 `if (!open) return null` 门控挂载内部 Body，不在父页面堆叠 `key=` 强制重挂载。
- **数据字典展示与筛选**：使用 `DictTag`、`DictSelect`（`src/components/dict-tag.tsx`）和 `DataTableDictionaryFilter`（`src/components/data-table-dictionary-filter.tsx`）。
- **权限守卫**：路由 `beforeLoad` 使用 `requirePermission(...)`（`src/lib/authz.tsx`），页面操作按钮使用 `<Can>`（`src/components/can.tsx`）。
- **表格 URL 查询参数**：使用 `defineTableSearch`（`src/lib/table-search.ts`）解析分页、排序、筛选与 `toQuery`/`query` 投影参数。

## 完成标准

- `rg -n "<(input|select|textarea|table)\b" apps/admin/src --glob "!*.test.*"` 在生产 JSX 中零命中。
- `./node_modules/.bin/oxlint --type-aware apps/admin/src` 零警告零错误，且 `./node_modules/.bin/tsc -p apps/admin/tsconfig.json --noEmit` 通过。
- `./node_modules/.bin/vitest run --root apps/admin` 全部通过（含 `architecture-boundary.test.ts`）。
