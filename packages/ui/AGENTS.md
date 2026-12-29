# `packages/ui` 组件库使用与开发规范

## 消费端使用规范（使用 `@tenson/ui` 时必读）

- **组件文案**：原语从 `<html lang>` 继承 **Locale**，内置 `zh-CN`、`en-US` 和 `ja-JP` 标签，并允许调用方传入 `locale` 或 `labels`。组件库只维护通用控件词条。业务翻译与 **Time Zone** 格式化由消费端处理。

- **圆角** 消费端沿用组件默认圆角。以 `--radius: 0.5rem` 为基准，微元素用 `rounded-sm` 或 `rounded-md`，交互控件用 `rounded-lg`，容器与浮层用 `rounded-xl`，圆形与药丸用 `rounded-full`。
- **图标统一**：界面图标统一使用 `@hugeicons/core-free-icons` 搭配 `<HugeiconsIcon aria-hidden ... />`，禁止在 JSX 中硬编码 Unicode 符号替代图标（如 `▸`/`▾`/`└`/`✓`/`✕` 等，由 `tests/architecture/source.test.ts` 守卫）。
- **表单必填标识**：可能为空且未填会校验失败的必填项统一使用 `<FieldLabel required>`（绑定单个表单控件 `htmlFor`）或 `<FieldTitle required>`（复合控件标题，配合 `aria-labelledby`），在标签右侧渲染 `aria-hidden` 红色 `*` 并附带 `data-required="true"`，不在标签文本手写 `*` 或 `（必选）`；自带默认值且交互上无法置空的控件（如 `SegmentedControl`、`Switch`、无空态 `Select`）不标 `*`。
- **`Select` 与 `SegmentedControl` 选型**：静态固定、短标签（2–4 字）、2–4 项且始终有明确默认值的单选（如视图切换、对等二态枚举）优先使用 `SegmentedControl`（搭配 `<FieldTitle id=...>` + `aria-labelledby`，`onValueChange` 判空 `if (next)`；默认 `w-fit` + `h-9`，表单内撑满传 `fullWidth`，紧凑行传 `size="sm"` 对齐 `h-8`）；选项 ≥ 5 项、文案较长、来自动态数据源或需支持「全部 / 未选」占位时使用 `Select`（传入可变数组 `items: Array<{ value, label }>`，确保 SSR 与弹层未打开时 `<SelectValue>` 正常解析且避免只读元组触发 `TS4104`）。布尔开关用 `Switch`，切换下方内容面板用 `Tabs`。
- **表格工具栏筛选器（`DataTableFacetedFilter`）**：表格工具栏的枚举/实体维度筛选统一使用 `DataTableFacetedFilter`（动态字典用 `DataTableDictionaryFilter`），不与 `Select` + `"__all__"` 哨兵值混用。后端按 ID 筛选而列表展示名称时（如 `jobId` / `jobName`），在列定义同时声明 `id` 与 `accessorKey` 并接入 `defineTableSearch` 的 `columnFilters`，由组件自动完成 ID Key 与展示名映射。带分组维度的选项必须通过 `option.group` 分组展示，禁止把分组名拼接进单行文案（如 `${name} (${group})`）。选项数 ≥ 10 或传 `searchable` 时自动切为可搜索 `Popover + Command` 弹层并固定底部清除按钮，禁止向 `DropdownMenuContent` 内嵌 `<input>`。
- **标准日期范围**：日期区间筛选直接使用 `<DatePicker mode="range" months={2} clearable />`，不拼装两个单日期输入框。
- **Dialog 滚动** 正文直接使用 `<ScrollArea>`，沿用内置滚动条。标题和底部操作区保持固定，弹窗高度随内容及可用视口自适应。保留各业务弹窗的布局需求，不统一写死高度或新增滚动封装。
- **内嵌滚动列表与树容器**：弹窗或面板内的定高/限高滚动树与明细列表统一使用 `<ScrollArea>`（原生支持 `max-h-*`），避免原生滚动条破坏圆角边框。
- **定高/被动拉伸容器的等分轨道范式**：当容器高度由外部布局决定（如等高多列网格、`row-span` 跨行布局、定高面板/侧栏）且内部为少量固定或同构子条目（通常 3–8 项，如键值元数据、摘要清单、状态项）时，列表容器使用 `flex-1` 搭配 `grid auto-rows-fr`（或 `grid-rows-N`）撑满剩余高度，使各子条目等分垂直轨道并垂直居中，消除容器底部孤立留白；条目数动态变化大或单条高度悬殊的列表禁用此模式，保持自然行高并配合 `<ScrollArea>`。
- **表格操作列规范**：`<DataTable>` 页面统一使用 `createActionsColumn`（含条件占位文本时传入 `emptyContent`），独立 `<Table>` 页面使用 `DataTableRowActions`（无 `DataTableProvider` 时继承页面 Locale）；高频操作外露（`maxInline` 1–2），次要/危险操作（`destructive: true`）折叠进 `⋯` 下拉菜单，不在操作列平铺多颗独立 `<Button>`。
- **无障碍绑定**：每个 `Checkbox` 显式传入 `id` 并与外层 `<label htmlFor>` 配对；仅含按钮或进度条的 `TableCell` 保留 `aria-label`；导航样式按钮使用 `<Link className={buttonVariants(...)}>`，不嵌套 `<Link><Button>`。

## Agent-Ready UI

- `createActionsColumn` 需传 `rowLabel` 或 `triggerLabel`。优先给 `createActionsColumn` 和 `DataTableRowActions` 传能唯一标识记录的 `rowLabel`，由原语按 **Locale** 组合内联动作与菜单名。`triggerLabel` 仅指定菜单名。`createExpandColumn`、`createTreeColumn` 与 `TreeTableCell` 同样通过 `rowLabel` 区分展开和折叠目标。
- 可操作控件用 `@ui-sdk` 支持的原语，按公开契约保留 `onValueChange`、可访问名称、焦点和禁用状态。每个目标只注册一次。`DropdownMenuTrigger` 和 `PopoverTrigger` 已可操作，按钮外观复用 `buttonVariants`，避免嵌套注册第二个 `Button`。复合控件里的图标按钮要能区分所属字段。名称须包含可见文字，同一分组内不得重名。
- 将 `data-agent-hidden`、`data-agent-secret` 和 `data-agent-confirm` 透传至对应的展示区、输入框和执行控件。`ConfirmDialog` 的 `agentConfirm` 默认开启，普通和危险样式均使用本地化后果。敏感数据分类与业务后果由消费端提供。
- 按 [admin-ui-verify](../../.agents/skills/admin-ui-verify/SKILL.md) 在消费页复查快照、操作、明暗主题与键盘路径。开发期 WebMCP 由 Admin 负责，组件库不注册全局工具。

## 组件库开发边界（修改 `packages/ui` 时必读）

- **领域无关** 组件接收通用数据，业务校验、数据转换和接口调用由消费端负责。
- **样式** `src/styles/globals.css` 直接引用 shadcn 样式。新增消费端时把源码目录加入 Tailwind 扫描范围。属性存在性变体使用 `has-data-disabled:*`。
- **`src/components/`、`src/blocks/` 与 `src/ai-elements/` 分工**：`src/components/` 专放上游 `shadcn`（`ui-sdk-luma`）标品组件（含 `trace`、`code-block`、`message`、`message-scroller`、`bubble` 等上游原语），便于后续随 CLI 同步升级；`src/blocks/` 专放通用自研复合组件（`chart`、`confirm-dialog`、`data-table`、`datetime-picker`、`dept-tree-select`、`dict-badge`、`rich-text-editor` 等），通过 `@tenson/ui/blocks/*` 导出；`src/ai-elements/` 专放项目自研 AI 复合组件（对齐 shadcn AI Elements 命名：`chat`、`prompt-input`、`message`、`reasoning`、`suggestion`、`confirmation`、`context`、`form-interrupt`、`feedback`、`tool-call`），通过 `@tenson/ui/ai-elements/*` 导出。图表原语（`src/blocks/chart.tsx`）统一基于 `echarts`（按需 Canvas 渲染）。
- **复合区块入口** 单文件区块由 `./blocks/*` 匹配。分目录维护的 `cascade-select`、`data-table`、`file-preview` 和 `rich-text-editor` 以 `src/blocks/<name>/index.tsx` 为唯一入口，在 `package.json` 的 `exports` 中显式声明 `./blocks/<name>`。消费端统一从 `@tenson/ui/blocks/<name>` 导入。
- **禁止擅自裁剪**：`packages/ui` 作为完整设计系统目录维护；除非用户明确要求，不删除尚未被消费的组件及其目录依赖（如 `shiki`、`@shadcn/react` 等）。
- **槽位属性覆写与函数式 `className`**：`@ui-sdk` 的 `usePart` 会覆盖直接写在槽位组件上的受管 DOM 属性（包括 `aria-controls` 与 `render={...}` 子元素上的 `data-slot`），覆写原生属性时统一使用 `render={(props) => <button {...props} aria-controls={...} />}`（参考 `password-input.tsx` 与 `number-input.tsx`），测试定位触发器优先使用语义选择器（如 `button[aria-haspopup]` 或可访问名称）而非自定义 `data-slot`；封装支持 `(state) => string` 的槽位时统一用 `mergePartClassName`（`src/lib/merge-part-class-name.ts`），不将函数式 `className` 直接传给 `cn(...)`。
- **`@ui-sdk` `CommandEmpty` 与 `MenuRadioGroup` 约束**：`CommandEmpty` 在有匹配项时仍保持空的 `role="status" aria-live="polite"` 节点挂载，必须搭配 `empty:p-0` 消除空节点竖向留白（不使用 `empty:hidden` 以免破坏无障碍播报）；`MenuRadioGroup` 本身即分组容器，禁止在其内部嵌套多个带 `MenuGroupLabel` 的 `MenuGroup`（会触发重复 `group-label` key 警告），分组单选菜单应为每个分组渲染独立的受控 `MenuRadioGroup`（各自提供唯一 `name` 并共享 `value` / `onValueChange`）。
- **SSR Hydration 与查表安全**：不在组件渲染期读取当前时间（`new Date()` / `getCurrentDateTime()` 延迟至打开弹层等事件中采样，参考 `datetime-picker.tsx`）；动态映射查表统一使用 `Object.hasOwn(...)` 替代 `key in map`（参考 `dict-badge.tsx`）。
- `RichTextEditor` 和 `RichTextViewer` 使用 Tiptap JSON。编辑器仅在调用方显式传入 `image` / `video` 配置时启用对应扩展，`data:video/` 限定白名单 MIME。
- `DataTable` 通过 `viewState`、`defaultViewState`、`onViewStateChange` 统一处理密度、列显隐、列序与列宽。组件按当前叶列对齐视图，保留工具列锚点和至少一列可见数据列。分页、筛选、勾选与展开继续独立受控。
- 持久化适配器通过 `onViewStateCommit` 接收稳定的视图快照和重置通知。拖拽期间 `onViewStateChange` 可提供即时宽度，松手后提交。视图选项和拖拽使用同一列宽上下限，浏览器存储、页面路由与身份归调用方。
- **组件 Locale**：原语继承页面 Locale，支持显式 `locale` 和 `labels`。宿主在 SSR 时通过 `UiLocaleProvider` 传入与 `<html lang>` 相同的值，保证首帧与浏览器一致。组件词条由 UI 包维护。
- **日期控件封装**：日历与日期选择统一基于 `@ui-sdk/react/calendar`、`@ui-sdk/react/date-input`、`@ui-sdk/react/date-picker`。

## 测试约定

- **同包独立测试**：在本包 `tests` 下按 `components`（原语）、`blocks`（通用复合区块）、`ai-elements`（AI 复合组件）和 `locale`（跨控件语种与无障碍）归档。一个模块有多个独立主题时按模块建目录，例如 `blocks/data-table` 分别验证渲染、筛选、行操作和视图状态。
- **运行环境** 通过包的公开导出验证组件。默认在 Node 中用 `renderToStaticMarkup` 验证 SSR、无障碍属性与公开 Props。注意 React 19 输出的驼峰属性，如 `autoComplete`。DOM 交互测试在文件顶部标明 `// @vitest-environment happy-dom`。
- **消费端边界**：绑定业务上下文或消费端二次封装的组件测试（如 `ServerDataTable`、`DictTag`、`LogDateRangeFilter`）归属消费方 `apps/admin`。通用表格和跨控件 **Locale** 行为可单独运行 `pnpm --filter @tenson/ui test tests/blocks/data-table tests/locale` 验证。

## 完成标准

- **单组件 / 局部样式与交互改动**：仅运行对应组件测试（`pnpm --filter @tenson/ui test <path>`）与 `pnpm --filter @tenson/ui typecheck`（纯样式微调可仅做改动文件 lint 与 typecheck）。
- **基础原语/公共样式改动或提交前验证**：运行 `pnpm --filter @tenson/ui test` 验证公开组件行为。
