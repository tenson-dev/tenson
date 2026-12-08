# 04: Plop CLI 现代业务模块代码生成器

**What to build:** 业务开发者只需在仓库根目录运行一条 Plop CLI 命令，输入新业务领域名、模块分组、权限前缀、核心字段与是否启用 **Data Scope**（或直接选择读取数据层已有 Drizzle 表定义推导字段），即可在数分钟内一键生成符合项目分层边界与全部安全/UI 红线的完整垂直切片骨架——包含可选数据表定义、后端路由/服务/校验 Schema、共享 **Permission** 常量占位以及管理端标准分页表格与弹窗表单，且生成产物经 OpenAPI 同步后可直接通过 Lint 与全仓 Typecheck。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 在仓库根目录集成 Plop CLI 入口与模板体系（工具归入 `devDependencies`），支持交互式与命令行传参两种模式收集领域名、模块分组、权限前缀、核心字段及是否启用 **Data Scope**
- [x] 支持从数据层现有 Drizzle Schema 文件解析表结构与列定义作为输入源，自动推导 DTO 字段、列表列与表单项，同时支持全新模块一并生成基础表 Schema 骨架
- [x] 生成的后端模块严格遵循既有垂直切片规范：Schema 基于 `@hono/zod-openapi`；Service 默认使用安全 `ILIKE` 模糊转义、`recordAuditDiff` 审计留痕，启用 **Data Scope** 时默认接入 `buildDataScopeFilter` 行级过滤（fail-closed）与部门/创建人边界；Route 统一通过 `runtime.protect` 挂载 **Permission**、限流与 **Audit Log**，禁止非空断言与跨模块越界导入
- [x] 自动在共享 **Permission** 目录中补齐标准 `list` / `create` / `update` / `delete` 权限常量占位（幂等可追踪），并安全完成或清晰输出路由/菜单/查询键注册接入点，遵循 `GLOSSARY.md` 规范词汇
- [x] 生成的管理端页面严格遵守设计系统与边界红线（ADR-0001）：路由守卫使用 `requirePermission`，URL 筛选使用 `defineTableSearch`，列表使用 `<AdminPage>` + `<ServerDataTable>` + `<Can>` + `createActionsColumn` + `<ConfirmActionDialog>`，新增/编辑弹窗使用 `<FormDialog>` + `@tanstack/react-form` + Zod + `@workspace/ui` 原语，写操作统一走 `useApiAction`，生成代码零原生 HTML 表单/表格元素
- [x] 编写自动化脚手架回归测试：以非交互模式生成一个覆盖 **Data Scope** 启用的示例模块（并覆盖从已有表推导场景），自动运行 OpenAPI 同步、类型感知 Oxlint（含原生控件禁用规则）与全仓 Typecheck 验证开箱全绿，并在测试结束后可靠清理临时生成产物

## Comments

- **2026-12-08**: 修复 `tooling/plop/templates/api-route.ts.hbs` 与 `tooling/plop/templates/db-schema.ts.hbs` 先前被格式化器换行破坏的字符串字面量，并在 `tooling/plop/scaffold.e2e.test.ts` 的 `runCmd` 中透传子进程 `stdout`/`stderr` 以便诊断。已验证 `pnpm --filter @workspace/plop test`（10/10 通过）、`pnpm test:scaffold-e2e`（覆盖 `scaffoldOrders` 新建 Data Scope 模块幂等重跑、`sysFiles` 已有表推导、`tsr generate`、`openapi:sync`、`oxlint --type-aware`、`typecheck`、`@workspace/shared test`、`admin test` 及清理还原全绿）、`oxfmt --check tooling/plop plopfile.mjs`、`pnpm lint`（0 errors/0 warnings）、`pnpm typecheck`（11/11 tasks）及 `git status`（无残留脚手架产物）。
