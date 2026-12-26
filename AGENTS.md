## 全局不变量

- **分层边界（通用底座 vs 业务扩展）** `packages/*`、通用运行时与核心系统模块始终保持业务无关，仅承载基础设施、权限/治理能力与声明式扩展点。下游基于 Tenson 二次开发时，可在独立业务目录（如 `pnpm gen:module`）与声明式扩展入口自由开发垂直业务、业务工具或外部渠道适配，勿侵入通用层；维护上游 Tenson 底座时，核心仓库不收录垂直行业业务或特定渠道硬绑定（详见 `docs/adr/0028-business-agnostic-foundation-boundary.md`）。
- **分支命名** 除 `main`、`develop` 外，创建和重命名分支均使用 `<类型>/<简短描述>`。类型见 `tooling/check-branch.ts`，移除工具自动添加的 Agent 前缀。
- **提交与 PR 标题** 本地 Commit（Lefthook `commit-msg`）与 PR 标题（`.github/workflows/pr-title.yml`）统一遵守 Conventional Commits 1.0.0（规则见 `tooling/check-commit.ts` 与 `docs/adr/0037-squash-merge-conventional-commits-and-changelog.md`）；仓库仅允许 Squash Merge（`PR_TITLE` + 空白正文）并在合并后自动删除来源分支，发版同步 `develop → main` 继续使用本地 `--ff-only`，禁止从 `develop` 向 `main` 发起 Squash PR。
- **数据库迁移 PR 规范** 单个 PR 默认至多新增 1 个 Drizzle 迁移脚本，严禁修改或删除目标分支已有的历史迁移与快照（由 `.github/workflows/pr-migrations.yml` 与 `tooling/check-migrations.ts` 校验，仅 PostgreSQL 事务边界例外可通过 `allow-multiple-migrations` 标签放行；详见 `packages/db/AGENTS.md`）。
- **领域词汇**：所有命名、注释、接口与测试术语严格遵循 `GLOSSARY.md`（使用 **User**、**Session**、**Department**、**Data Scope**、**Authorization Snapshot** 等规范词，避免同义词漂移）。
- **标准库与既有生态优先**：新增工具函数或通用能力前，优先使用 Node/Web/ES2024 标准库（`Map.groupBy`、`URL.parse`、`Object.hasOwn`、`AbortSignal.timeout`、`Promise.withResolvers`）及 `pnpm-workspace.yaml` 已选型生态依赖，避免同类库并存或手写协议/安全解析器。
- **依赖** 共享版本归入 `pnpm-workspace.yaml` 的 `catalog:`。依赖方向与工具归类见 `tests/architecture/`。
- **OpenAPI 契约** 修改路由或 Schema 后运行 `pnpm openapi:check`，该命令会先同步生成客户端再检查差异。
- **类型来源** 同一契约优先复用已有类型。Zod 按解析前后选 `z.input` 和 `z.output`，Drizzle 按读写选 `$inferSelect` 和 `$inferInsert`，Admin 使用生成客户端。用 `Pick`、`Omit` 和交叉类型表达差异。结构相同时先核对业务含义。
- **国际化** 同步维护 `zh-CN`、`en-US`、`ja-JP`，遵循 ADR-0008 至 ADR-0010。
- **分级验证与完成门禁** 按改动范围选择最小必要验证，严禁对小改动盲目跑全量测试或整仓 `pnpm check`：
  - **局部微调**（样式/尺寸、单组件 props、纯文案或注释，不涉及逻辑、契约、路由或跨模块依赖）：仅对改动文件执行 `pnpm exec oxfmt --check <files>`、`pnpm exec oxlint <files>`、受影响包的 `typecheck` 及直接关联的单个测试文件（无直接单测可跳过测试）。
  - **逻辑修改 / 模块级变更**：运行受影响模块的定点测试，并按实际触达面补跑单项检查（改词条跑 `pnpm i18n:check`，改路由/Schema 跑 `pnpm openapi:check`，改数据库 Schema/迁移跑 `pnpm db:check`，改边界规则跑 `pnpm architecture:check`）。
  - **提交前 / PR 合并前 / 大范围重构 / 用户明确要求全量验证**：再运行完整 `pnpm check` 与受影响工作区全量测试。
- **避免过度防御性编程** 仅在信任边界（外部输入、跨服务/存储响应、权限校验）做必要校验，不在内部已强类型约束路径堆砌冗余判空与重复兜底分支。
- **通用层拒绝业务特判** 修改底层包、通用运行时（如 `packages/agent`）或通用 LLM Prompt 时，禁止为单个业务场景硬编码具体业务名、技能/工具标识或罗列业务名词黑名单；必须从第一性原理收口通用语义边界或提供声明式抽象，确保新增同类业务时无需回改通用层。
- **新功能先质疑旧假设，拒绝打补丁式演进** 规划或实现新功能时，不得默认把既有接口、模型或交互局限当成不可动的前提；若新需求暴露底层边界不一致，应先提出并执行源头升级，而非新增派生标记或旁路接口掩盖问题。
- **保护本地技能与工具目录** 执行仓库卫生、清理或发布检查时，严禁删除 `.agents/skills/`、`.claude/skills/` 与 `skills-lock.json`。
- **评审与全栈核查收敛** 交叉评审仅针对受影响模块做定点验证；凡涉及 `apps/admin/src/routes/` 或页面组件的全栈改动，即使后端为主也必须对照 `apps/admin/AGENTS.md` 与 `packages/ui/AGENTS.md` 核查 UI 控件、表格工具栏与无障碍绑定。

## 按分支加载的规范指针

- **跨包依赖、包归属矩阵或 `packages/{shared,api-client}`**：阅读 `docs/agents/architecture-boundaries.md`。
- **官网页面、Fumadocs 文档站（`apps/web`）或三语官方文档编写**：阅读 `apps/web/AGENTS.md`。
- **后端路由、Service、RBAC/Data Scope、Session、Redis 或 Audit Log**：阅读 `apps/api/AGENTS.md`。
- **Admin 页面、表单、表格、弹窗或接口请求/变更**：阅读 `apps/admin/AGENTS.md`（涉及页面 UI 控件时一并阅读 `packages/ui/AGENTS.md`）。
- **UI 原语、`@ui-sdk/react` 封装、样式或 Tailwind `@source`**：阅读 `packages/ui/AGENTS.md` 与根目录 `DESIGN.md`（视觉风格、品牌锁标、色彩/字体/圆角令牌与组件规范）。
- **Drizzle Schema、迁移、`ltree`、字段加密、Data Scope SQL 或连接池**：阅读 `packages/db/AGENTS.md`。

## Agent 协作约定

- **领域文档**：单上下文布局（根目录 `GLOSSARY.md` 与 `docs/adr/`）；探索代码前阅读 `docs/agents/domain.md`。
- **需求与 Issue 追踪**：GitHub Issues（`tenson-dev/tenson`，通过 `gh` CLI 操作）；读写规格、路线图或工单前阅读 `docs/agents/issue-tracker.md`。
- **分诊标签**：五类标准分诊角色（`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`）；使用标签前阅读 `docs/agents/triage-labels.md`。
