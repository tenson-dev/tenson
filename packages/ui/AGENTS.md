# `packages/ui` 组件库编码与边界规范

## 领域无关边界（Domain-agnostic）

- **纯展示与交互层**：本包仅依赖 React、Tailwind、`@ui-sdk/*` 及通用展示库（图标、富文本编辑器、图表、表格内核）；禁止引入 `@workspace/api-client`、`@workspace/db`、`@workspace/auth` 或 `apps/*` 中的任何业务逻辑与接口调用。
- **样式扫描路径**：`src/styles/globals.css` 中的 `@source` 必须指向真实存在的消费端源码目录（例如 `@source "../../../../apps/admin/src/**/*.{ts,tsx}";`），禁止遗留无效相对路径。
- **四档圆角阶梯**：以 `globals.css` 的 `--radius: 0.5rem` 为基准，严格收敛为四档——微元素/内嵌项 `rounded-sm` / `rounded-md`（`Checkbox`、菜单项、小标签）、交互控件 `rounded-lg`（`Button`、`ButtonGroup`、`Input`、`SelectTrigger`、`Textarea` 等）、容器/浮层 `rounded-xl`（`Card`、`Dialog`、`Popover`、`DropdownMenuContent`、`SelectContent`、`DataTable` 容器）、圆形/药丸 `rounded-full`（`Avatar`、`Switch`、`Badge`/`DictBadge`）；禁止新增 `rounded-2xl` / `rounded-3xl` / `rounded-4xl`。

## 目录库保留策略

- **禁止擅自裁剪**：`packages/ui` 作为完整设计系统目录维护；除非用户明确要求，禁止删除尚未被 `apps/admin` 消费的组件及其目录依赖（如 `shiki`、`@shadcn/react` 等）。图表原语（`src/components/chart.tsx`）统一基于 `echarts`（按需 Canvas 渲染）。

## `@ui-sdk/react` 封装约定与避坑

- **槽位属性覆写**：`@ui-sdk` 的 `usePart` 会覆盖直接写在槽位组件上的 DOM 属性（如按钮上的 `aria-controls`）；需要覆写槽位原生属性时，统一使用 `render={(props) => <button {...props} aria-controls={...} />}`（参考 `password-input.tsx` 与 `number-input.tsx`）。
- **Select 可变选项类型**：`@ui-sdk/core` 的 `Select` `items` 类型为可变数组 `ListData<T>`，封装或调用时传入 `Array<{ value, label }>`，避免 `as const` 只读元组触发 `TS4104`。
- **日期控件封装**：日历与日期选择统一基于 `@ui-sdk/react/calendar`、`@ui-sdk/react/date-input`、`@ui-sdk/react/date-picker`；范围选择走原生 `mode="range"`，不拼装双输入框。
- **表格操作列组件**：`DataTableRowActions` 通过 `useOptionalDataTable` 在无 `DataTableProvider` 时回退到 `DATA_TABLE_LABELS.zh`，使其同时适配 `<DataTable>` 与独立 `<Table>`。

## 测试约定

- `packages/ui` 不包含独立 Vitest 运行器；新增或修改关键原语时，在 `apps/admin/src/components/*.test.tsx` 中通过 `react-dom/server` 的 `renderToStaticMarkup` 验证 SSR 渲染、无障碍属性与交互语义（注意 React 19 输出驼峰属性如 `autoComplete`）。

## 完成标准

- `./node_modules/.bin/oxlint --type-aware packages/ui/src` 对本次改动文件零警告零错误。
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` 通过。
- `apps/admin` 中对应组件测试（`./node_modules/.bin/vitest run --root apps/admin`）全部通过。
