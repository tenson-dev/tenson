## 全局不变量

- **Git 分支命名**：无论使用何种工具、处于哪个开发环境、工作树或分支，创建或重命名分支时一律禁止使用任何 Agent 的名称或标识作为前缀。工具自动添加的此类前缀也必须移除。任务分支按工作类型命名，格式为 `<类型>/<简短描述>`，例如 `refactor/remove-redundant-guards`。
- **领域词汇**：所有命名、注释、接口与测试术语严格遵循 `GLOSSARY.md`（使用 **User**、**Session**、**Department**、**Data Scope**、**Authorization Snapshot** 等规范词，避免同义词漂移）。
- **标准库与既有生态优先**：新增工具函数或通用能力前，优先使用 Node/Web/ES2024 标准库（`Map.groupBy`、`URL.parse`、`Object.hasOwn`、`AbortSignal.timeout`、`Promise.withResolvers`）及 `pnpm-workspace.yaml` 已选型生态依赖，避免同类库并存或手写协议/安全解析器。
- **依赖版本**：跨包共享依赖统一写入 `pnpm-workspace.yaml` 的 `catalog:` 并在各包引用 `catalog:`，禁止写入 `"latest"`；构建、样式与测试期工具仅归入 `devDependencies`。
- **OpenAPI 契约**：API 类型以静态生成为准；修改 `apps/api` 路由或 schema 后执行 `pnpm openapi:sync`，确保 `pnpm openapi:check` 零漂移。
- **类型优先从 Schema 推导**，已有类型直接复用，禁止逐字段重复声明同一契约。Zod 解析结果用 `z.infer<typeof schema>` 或 `z.output`，解析前的输入用 `z.input`。Drizzle 查询行和插入数据分别用 `$inferSelect` 和 `$inferInsert`。Admin 从 `@workspace/api-client` 获取接口类型。业务层仅取部分字段、转换字段或补充上下文时，用 `Pick`、`Omit` 和交叉类型表达差异。
- **国际化**：后台支持 `zh-CN`、`en-US`、`ja-JP`。新增业务词条同时维护三个语种的 Key 和 ICU 占位符，遵循 ADR-0008、ADR-0009 与 ADR-0010。
- **完成门禁**：修改后通过 `pnpm check`（含 `pnpm i18n:check`）与受影响工作区测试。

## 按分支加载的规范指针

- **跨包依赖、包归属矩阵、`packages/{shared,api-client}` 或 `apps/web` 文档站**：阅读 `docs/agents/architecture-boundaries.md`。
- **后端路由、Service、RBAC/Data Scope、Session、Redis 或 Audit Log**：阅读 `apps/api/AGENTS.md`。
- **Admin 页面、表单、表格、弹窗或接口请求/变更**：阅读 `apps/admin/AGENTS.md`（涉及页面 UI 控件时一并阅读 `packages/ui/AGENTS.md`）。
- **UI 原语、`@ui-sdk/react` 封装、样式或 Tailwind `@source`**：阅读 `packages/ui/AGENTS.md`。
- **Drizzle Schema、迁移、`ltree`、字段加密、Data Scope SQL 或连接池**：阅读 `packages/db/AGENTS.md`。

## Agent 协作约定

- **领域文档**：单上下文布局（根目录 `GLOSSARY.md` 与 `docs/adr/`）；探索代码前阅读 `docs/agents/domain.md`。
- **需求与 Issue 追踪**：本地 Markdown 追踪于 `.scratch/<feature>/`；读写规格或工单前阅读 `docs/agents/issue-tracker.md`。
- **分诊标签**：五类标准分诊角色（`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`）；使用标签前阅读 `docs/agents/triage-labels.md`。
