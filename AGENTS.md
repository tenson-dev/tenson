## 全局不变量

- **分支命名** 除 `main`、`develop` 外，创建和重命名分支均使用 `<类型>/<简短描述>`。类型见 `tooling/check-branch.ts`，移除工具自动添加的 Agent 前缀。
- **领域词汇**：所有命名、注释、接口与测试术语严格遵循 `GLOSSARY.md`（使用 **User**、**Session**、**Department**、**Data Scope**、**Authorization Snapshot** 等规范词，避免同义词漂移）。
- **标准库与既有生态优先**：新增工具函数或通用能力前，优先使用 Node/Web/ES2024 标准库（`Map.groupBy`、`URL.parse`、`Object.hasOwn`、`AbortSignal.timeout`、`Promise.withResolvers`）及 `pnpm-workspace.yaml` 已选型生态依赖，避免同类库并存或手写协议/安全解析器。
- **依赖** 共享版本归入 `pnpm-workspace.yaml` 的 `catalog:`。依赖方向与工具归类见 `tests/architecture/`。
- **OpenAPI 契约** 修改路由或 Schema 后运行 `pnpm openapi:check`，该命令会先同步生成客户端再检查差异。
- **类型来源** 同一契约优先复用已有类型。Zod 按解析前后选 `z.input` 和 `z.output`，Drizzle 按读写选 `$inferSelect` 和 `$inferInsert`，Admin 使用生成客户端。用 `Pick`、`Omit` 和交叉类型表达差异。结构相同时先核对业务含义。
- **国际化** 同步维护 `zh-CN`、`en-US`、`ja-JP`，遵循 ADR-0008 至 ADR-0010。
- **完成门禁** 运行 `pnpm check` 和受影响工作区的测试。单独验证架构规则用 `pnpm architecture:check`。
- **避免过度防御性编程** 仅在信任边界（外部输入、跨服务/存储响应、权限校验）做必要校验，不在内部已强类型约束路径堆砌冗余判空与重复兜底分支。
- **保护本地技能与工具目录** 执行仓库卫生、清理或发布检查时，严禁删除 `.agents/skills/`、`.claude/skills/` 与 `skills-lock.json`。
- **评审与全栈核查收敛** 交叉评审仅针对受影响模块做定点验证；凡涉及 `apps/admin/src/routes/` 或页面组件的全栈改动，即使后端为主也必须对照 `apps/admin/AGENTS.md` 与 `packages/ui/AGENTS.md` 核查 UI 控件、表格工具栏与无障碍绑定。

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
