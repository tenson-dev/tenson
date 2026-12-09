# `packages/ui` 组件库编码与边界规范

## 领域无关边界（Domain-agnostic）

- **纯展示与交互层**：本包仅依赖 React、Tailwind、`@ui-sdk/*` 及通用展示库（图标、富文本编辑器、图表、表格内核）；禁止引入 `@workspace/api-client`、`@workspace/db`、`@workspace/auth` 或 `apps/*` 中的任何业务逻辑与接口调用。
- **样式扫描路径与 `shadcn` 样式源**：`src/styles/globals.css` 中的 `@source` 必须指向真实存在的消费端源码目录（例如 `@source "../../../../apps/admin/src/**/*.{ts,tsx}";`），禁止遗留无效相对路径；`shadcn` 保留在 `devDependencies` 并直接 `@import "shadcn/tailwind.css"`，不手工 vendor 上游 CSS；Tailwind v4 属性存在性选择器写 `has-data-disabled:*`（勿误写为 `has-[data-disabled]:*`）。
- **四档圆角阶梯**：以 `globals.css` 的 `--radius: 0.5rem` 为基准，严格收敛为四档——微元素/内嵌项 `rounded-sm` / `rounded-md`（`Checkbox`、菜单项、小标签）、交互控件 `rounded-lg`（`Button`、`ButtonGroup`、`Input`、`SelectTrigger`、`Textarea` 等）、容器/浮层 `rounded-xl`（`Card`、`Dialog`、`Popover`、`DropdownMenuContent`、`SelectContent`、`DataTable` 容器）、圆形/药丸 `rounded-full`（`Avatar`、`Switch`、`Badge`/`DictBadge`）；禁止新增 `rounded-2xl` / `rounded-3xl` / `rounded-4xl`。

## 目录分层与保留策略

- **`src/components/` 与 `src/blocks/` 分工**：`src/components/` 专放上游 `shadcn`（`ui-sdk-luma`）标品组件，便于后续随 CLI 同步升级；`src/blocks/` 专放项目自研复合组件（`chart`、`confirm-dialog`、`data-table`、`datetime-picker`、`dept-tree-select`、`dict-badge`、`rich-text-editor`），通过 `@workspace/ui/blocks/*` 导出。
- **禁止擅自裁剪**：`packages/ui` 作为完整设计系统目录维护；除非用户明确要求，禁止删除尚未被 `apps/admin` 消费的组件及其目录依赖（如 `shiki`、`@shadcn/react` 等）。图表原语（`src/blocks/chart.tsx`）统一基于 `echarts`（按需 Canvas 渲染）。

## `@ui-sdk/react` 封装约定与避坑

- **槽位属性覆写与函数式 `className`**：`@ui-sdk` 的 `usePart` 会覆盖直接写在槽位组件上的 DOM 属性（如按钮上的 `aria-controls`），覆写原生属性时统一使用 `render={(props) => <button {...props} aria-controls={...} />}`（参考 `password-input.tsx` 与 `number-input.tsx`）；封装支持 `(state) => string` 的 `@ui-sdk/react` 槽位时统一用 `mergePartClassName`（`src/lib/merge-part-class-name.ts`），勿将函数式 `className` 直接传给 `cn(...)`。
- **SSR Hydration 与查表安全**：不在组件渲染期读取当前时间（`new Date()` / `getCurrentDateTime()` 延迟至打开弹层等事件中采样，参考 `datetime-picker.tsx`）；动态映射查表统一使用 `Object.hasOwn(...)` 替代 `key in map`（参考 `dict-badge.tsx`）。
- **富文本媒体默认关闭与 `DataTable` 部分受控**：`RichTextEditor` 默认不注册 `SafeImage` / `Video` 扩展（仅在调用方显式传入 `image` / `video` 配置时启用，且 `data:video/` 限定白名单 MIME），默认 Schema 与 `@workspace/shared` 公告白名单一致；`DataTable` 采用 TanStack Table v9 部分受控状态，仅为调用方显式受控的 slice 传 `state`，不为未受控 slice 在外层镜像 `useState`。
- **Select 可变选项类型**：`@ui-sdk/core` 的 `Select` `items` 类型为可变数组 `ListData<T>`，封装或调用时传入 `Array<{ value, label }>`，避免 `as const` 只读元组触发 `TS4104`。
- **日期控件封装**：日历与日期选择统一基于 `@ui-sdk/react/calendar`、`@ui-sdk/react/date-input`、`@ui-sdk/react/date-picker`；范围选择走原生 `mode="range"`，不拼装双输入框。
- **表格操作列组件**：`DataTableRowActions` 通过 `useOptionalDataTable` 在无 `DataTableProvider` 时回退到 `DATA_TABLE_LABELS.zh`，使其同时适配 `<DataTable>` 与独立 `<Table>`。
- **表单必填标识**：`FieldLabel` 与 `FieldTitle`（`src/components/field.tsx`）提供统一的 `required?: boolean` 属性，在标签右侧渲染 `aria-hidden` 红色 `*` 并附带 `data-required="true"`，消费端直接传 `required` 而非手写星号。

## 测试约定

- `packages/ui` 不包含独立 Vitest 运行器；新增或修改关键原语时，在 `apps/admin/src/components/*.test.tsx` 中通过 `react-dom/server` 的 `renderToStaticMarkup` 验证 SSR 渲染、无障碍属性与交互语义（注意 React 19 输出驼峰属性如 `autoComplete`）。

## 完成标准

- `./node_modules/.bin/oxlint --type-aware packages/ui/src` 零警告零错误。
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` 通过。
- `apps/admin` 中对应组件测试（`./node_modules/.bin/vitest run --root apps/admin`）全部通过。
