# `packages/ui` 组件库使用与开发规范

## 消费端使用规范（使用 `@workspace/ui` 时必读）

- **组件文案**：原语从 `<html lang>` 继承 **Locale**，内置 `zh-CN`、`en-US` 和 `ja-JP` 标签，并允许调用方传入 `locale` 或 `labels`。组件库只维护通用控件词条。业务翻译与 **Time Zone** 格式化由消费端处理。

- **四档圆角阶梯**：以 `globals.css` 的 `--radius: 0.5rem` 为基准，消费端直接使用组件默认圆角，不覆写 `rounded-lg`，不使用 `rounded-2xl` / `rounded-3xl` / `rounded-4xl`——微元素/内嵌项 `rounded-sm` / `rounded-md`（`Checkbox`、菜单项、小标签）、交互控件 `rounded-lg`（`Button`、`ButtonGroup`、`Input`、`SelectTrigger`、`Textarea` 等）、容器/浮层 `rounded-xl`（`Card`、`Dialog`、`Popover`、`DropdownMenuContent`、`SelectContent`、`DataTable` 容器）、圆形/药丸 `rounded-full`（`Avatar`、`Switch`、`Badge`/`DictBadge`）。
- **表单必填标识**：可能为空且未填会校验失败的必填项统一使用 `<FieldLabel required>`（绑定单个表单控件 `htmlFor`）或 `<FieldTitle required>`（复合控件标题，配合 `aria-labelledby`），在标签右侧渲染 `aria-hidden` 红色 `*` 并附带 `data-required="true"`，不在标签文本手写 `*` 或 `（必选）`；自带默认值且交互上无法置空的控件（如 `SegmentedControl`、`Switch`、无空态 `Select`）不标 `*`。
- **`Select` 与 `SegmentedControl` 选型**：静态固定、短标签（2–4 字）、2–4 项且始终有明确默认值的单选（如视图切换、对等二态枚举）优先使用 `SegmentedControl`（搭配 `<FieldTitle id=...>` + `aria-labelledby`，`onValueChange` 判空 `if (next)`；默认 `w-fit` + `h-9`，表单内撑满传 `fullWidth`，紧凑行传 `size="sm"` 对齐 `h-8`）；选项 ≥ 5 项、文案较长、来自动态数据源或需支持「全部 / 未选」占位时使用 `Select`（传入可变数组 `items: Array<{ value, label }>`，确保 SSR 与弹层未打开时 `<SelectValue>` 正常解析且避免只读元组触发 `TS4104`）。布尔开关用 `Switch`，切换下方内容面板用 `Tabs`。
- **表格工具栏筛选器（`DataTableFacetedFilter`）**：表格工具栏的枚举/实体维度筛选统一使用 `DataTableFacetedFilter`（动态字典用 `DataTableDictionaryFilter`），不与 `Select` + `"__all__"` 哨兵值混用。后端按 ID 筛选而列表展示名称时（如 `jobId` / `jobName`），在列定义同时声明 `id` 与 `accessorKey` 并接入 `defineTableSearch` 的 `columnFilters`，由组件自动完成 ID Key 与展示名映射。带分组维度的选项必须通过 `option.group` 分组展示，禁止把分组名拼接进单行文案（如 `${name} (${group})`）。选项数 ≥ 10 或传 `searchable` 时自动切为可搜索 `Popover + Command` 弹层并固定底部清除按钮，禁止向 `DropdownMenuContent` 内嵌 `<input>`。
- **标准日期范围**：日期区间筛选直接使用 `<DatePicker mode="range" months={2} clearable />`，不拼装两个单日期输入框。
- **内嵌滚动列表与树容器**：弹窗或面板内的定高/限高滚动树与明细列表统一使用 `<ScrollArea>`（原生支持 `max-h-*`），避免原生滚动条破坏圆角边框。
- **定高/被动拉伸容器的等分轨道范式**：当容器高度由外部布局决定（如等高多列网格、`row-span` 跨行布局、定高面板/侧栏）且内部为少量固定或同构子条目（通常 3–8 项，如键值元数据、摘要清单、状态项）时，列表容器使用 `flex-1` 搭配 `grid auto-rows-fr`（或 `grid-rows-N`）撑满剩余高度，使各子条目等分垂直轨道并垂直居中，消除容器底部孤立留白；条目数动态变化大或单条高度悬殊的列表禁用此模式，保持自然行高并配合 `<ScrollArea>`。
- **表格操作列规范**：`<DataTable>` 页面统一使用 `createActionsColumn`（含条件占位文本时传入 `emptyContent`），独立 `<Table>` 页面使用 `DataTableRowActions`（无 `DataTableProvider` 时继承页面 Locale）；高频操作外露（`maxInline` 1–2），次要/危险操作（`destructive: true`）折叠进 `⋯` 下拉菜单，不在操作列平铺多颗独立 `<Button>`。
- **无障碍绑定**：每个 `Checkbox` 显式传入 `id` 并与外层 `<label htmlFor>` 配对；仅含按钮或进度条的 `TableCell` 保留 `aria-label`；导航样式按钮使用 `<Link className={buttonVariants(...)}>`，不嵌套 `<Link><Button>`。

## 组件库开发边界（修改 `packages/ui` 时必读）

- **领域无关（Domain-agnostic）**：本包仅依赖 React、Tailwind、`@ui-sdk/*` 及通用展示库（图标、富文本编辑器、图表、表格内核）；严禁引入 `@workspace/api-client`、`@workspace/db` 或 `apps/*` 中的任何业务逻辑与接口调用。
- **样式扫描路径与 `shadcn` 样式源**：`src/styles/globals.css` 中的 `@source` 必须指向真实存在的消费端源码目录（例如 `@source "../../../../apps/admin/src/**/*.{ts,tsx}";`）；`shadcn` 保留在 `devDependencies` 并直接 `@import "shadcn/tailwind.css"`，不手工 vendor 上游 CSS；Tailwind v4 属性存在性选择器写 `has-data-disabled:*`（勿写 `has-[data-disabled]:*`）。
- **`src/components/` 与 `src/blocks/` 分工**：`src/components/` 专放上游 `shadcn`（`ui-sdk-luma`）标品组件，便于后续随 CLI 同步升级；`src/blocks/` 专放项目自研复合组件（`chart`、`confirm-dialog`、`data-table`、`datetime-picker`、`dept-tree-select`、`dict-badge`、`rich-text-editor`），通过 `@workspace/ui/blocks/*` 导出。图表原语（`src/blocks/chart.tsx`）统一基于 `echarts`（按需 Canvas 渲染）。
- **禁止擅自裁剪**：`packages/ui` 作为完整设计系统目录维护；除非用户明确要求，不删除尚未被消费的组件及其目录依赖（如 `shiki`、`@shadcn/react` 等）。
- **槽位属性覆写与函数式 `className`**：`@ui-sdk` 的 `usePart` 会覆盖直接写在槽位组件上的受管 DOM 属性（包括 `aria-controls` 与 `render={...}` 子元素上的 `data-slot`），覆写原生属性时统一使用 `render={(props) => <button {...props} aria-controls={...} />}`（参考 `password-input.tsx` 与 `number-input.tsx`），测试定位触发器优先使用语义选择器（如 `button[aria-haspopup]` 或可访问名称）而非自定义 `data-slot`；封装支持 `(state) => string` 的槽位时统一用 `mergePartClassName`（`src/lib/merge-part-class-name.ts`），不将函数式 `className` 直接传给 `cn(...)`。
- **`@ui-sdk` `CommandEmpty` 与 `MenuRadioGroup` 约束**：`CommandEmpty` 在有匹配项时仍保持空的 `role="status" aria-live="polite"` 节点挂载，必须搭配 `empty:p-0` 消除空节点竖向留白（不使用 `empty:hidden` 以免破坏无障碍播报）；`MenuRadioGroup` 本身即分组容器，禁止在其内部嵌套多个带 `MenuGroupLabel` 的 `MenuGroup`（会触发重复 `group-label` key 警告），分组单选菜单应为每个分组渲染独立的受控 `MenuRadioGroup`（各自提供唯一 `name` 并共享 `value` / `onValueChange`）。
- **SSR Hydration 与查表安全**：不在组件渲染期读取当前时间（`new Date()` / `getCurrentDateTime()` 延迟至打开弹层等事件中采样，参考 `datetime-picker.tsx`）；动态映射查表统一使用 `Object.hasOwn(...)` 替代 `key in map`（参考 `dict-badge.tsx`）。
- `RichTextEditor` 默认不注册 `SafeImage` / `Video` 扩展（仅在调用方显式传入 `image` / `video` 配置时启用，且 `data:video/` 限定白名单 MIME），默认 Schema 与 `@workspace/shared` 公告白名单一致。
- `DataTable` 通过 `viewState`、`defaultViewState`、`onViewStateChange` 统一处理密度、列显隐、列序与列宽。组件按当前叶列对齐视图，保留工具列锚点和至少一列可见数据列。分页、筛选、勾选与展开继续独立受控。
- 持久化适配器通过 `onViewStateCommit` 接收稳定的视图快照和重置通知。拖拽期间 `onViewStateChange` 可提供即时宽度，松手后提交。视图选项和拖拽使用同一列宽上下限，浏览器存储、页面路由与身份归调用方。
- **组件 Locale**：原语继承页面 Locale，支持显式 `locale` 和 `labels`。宿主在 SSR 时通过 `UiLocaleProvider` 传入与 `<html lang>` 相同的值，保证首帧与浏览器一致。组件词条由 UI 包维护。
- **日期控件封装**：日历与日期选择统一基于 `@ui-sdk/react/calendar`、`@ui-sdk/react/date-input`、`@ui-sdk/react/date-picker`。

## 测试约定

- **包内就近测试**：纯 `@workspace/ui` 原语（`src/components/`）与复合区块（`src/blocks/`）的单元测试均与源码同目录（如 `ui-primitives.test.tsx`、`date-components.test.tsx`、`segmented-control.test.tsx`、`data-table.test.tsx`、`dept-tree-select.test.tsx`、`phone-input.test.tsx`、`rich-text-editor.test.tsx`），使用本包 `vitest.config.ts`（`environment: "node"`）运行，不放到 `apps/admin`。
- **导出自测与 SSR 契约**：测试优先通过包自引用路径（`@workspace/ui/components/*`、`@workspace/ui/blocks/*`）导入以同步校验 `package.json` `exports`；用 `react-dom/server` 的 `renderToStaticMarkup` 验证 SSR 渲染、无障碍属性（注意 React 19 输出驼峰属性如 `autoComplete`）与公开 Props 行为。
- **消费端边界**：绑定业务上下文或消费端二次封装的组件测试（如 `ServerDataTable`、`DictTag`、`LogDateRangeFilter`）归属消费方 `apps/admin`。

## 完成标准

- `./node_modules/.bin/oxlint --type-aware packages/ui/src` 零警告零错误。
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` 通过。
- `pnpm --filter @workspace/ui test`（或 `./node_modules/.bin/vitest run --root packages/ui`）全部通过。
