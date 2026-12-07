# 架构与包边界规范

定义本 Monorepo 的单向依赖图与各工作区职责归属。若修改与现有 ADR（`docs/adr/0001`–`0007`）冲突，必须显式指出后再决策。

## 单向依赖图（Dependency DAG）

| 工作区                | 允许依赖的内部包                                                                        | 职责与硬边界                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| :-------------------- | :-------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`     | 无                                                                                      | **纯类型、常量与同构 Schema 单点真相**：仅允许零传递依赖的纯同构校验库（`zod`），禁止引入 Node/DOM/框架/数据库驱动等环境耦合依赖；持有 `PERMISSIONS`、`DATA_SCOPES`、`DICT_CODES`、`REALTIME_EVENT_TYPES`、共享 Zod Schema、富文本 AST 白名单校验与纯工具函数。                                                                                                                                                                               |
| `packages/db`         | `@workspace/shared`                                                                     | **数据层独占边界**：详见 `packages/db/AGENTS.md`。                                                                                                                                                                                                                                                                                                                                                                                            |
| `packages/auth`       | `@workspace/db`、`@workspace/shared`                                                    | **双平面认证拆分（ADR-0003）**：严格按 `./server` 与 `./client` 子路径导出，禁止恢复根出口 `"."`；`/api/auth/admin/*` 仅限进程内经 `sessionGovernance` 调用，HTTP 层硬拦截。                                                                                                                                                                                                                                                                  |
| `packages/api-client` | 无                                                                                      | **静态契约产物（ADR-0002）**：`src/generated/schema.d.ts` 由 `apps/api/dist/openapi.json` 生成，禁止手改生成文件；仅维护 `src/index.ts` 客户端工厂。                                                                                                                                                                                                                                                                                          |
| `packages/ui`         | 无                                                                                      | **领域无关设计系统**：详见 `packages/ui/AGENTS.md`。                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/api`            | `@workspace/db`、`@workspace/auth/server`、`@workspace/shared`                          | **独立 Hono 后端**：详见 `apps/api/AGENTS.md`。                                                                                                                                                                                                                                                                                                                                                                                               |
| `apps/admin`          | `@workspace/api-client`、`@workspace/auth/client`、`@workspace/shared`、`@workspace/ui` | **独立 TanStack Start 后台**：详见 `apps/admin/AGENTS.md`。                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/web`            | 无                                                                                      | **Fumadocs 文档站（ADR-0007）**：文档源文件位于 `content/docs/`，加载器已启用 `slugsPlugin`、`lucideIconsPlugin`、`statusBadgesPlugin`；新增文档页须配置有效 Lucide `icon` frontmatter（构建零 Unknown icon 警告）并同步首页 `QUICK_DOCS`；预览外链走 `VITE_ADMIN_URL` / `VITE_API_REFERENCE_URL` 覆盖；`start` 脚本中 `--config ../../serve.json` 相对 `.output/public` 解析，勿改路径；变更架构、权限模型或核心功能模块时同步更新对应文档。 |

## 依赖卫生与驱动隔离

- **共享版本收口**：被两个及以上工作区使用的第三方依赖统一声明在 `pnpm-workspace.yaml` `catalog:`，各包 `package.json` 仅写 `"catalog:"`。
- **依赖分类卫生**：纯构建、样式与测试工具（如 `tailwindcss`、`shadcn`、`typescript`、`vitest`、`drizzle-kit`、`testcontainers`、`@testcontainers/*`）仅归入 `devDependencies`，不污染运行时 `dependencies`（由 `apps/admin/src/lib/architecture-boundary.test.ts` 自动守卫）。
- **生产数据驱动隔离与测试容器分工**：生产数据驱动与迁移工具（`pg`、`drizzle-kit`）仅归属 `packages/db`，`apps/api` 通过 `@workspace/db` 消费连接池与 `type DbPool`；容器测试工具（`testcontainers`、`@testcontainers/*`）不进入生产运行时，通过 `pnpm-workspace.yaml` `catalog:` 在需要运行集成测试的工作区（如 `packages/db`、`apps/api`）的 `devDependencies` 中按需声明。
- **依赖变更同步**：增删依赖后同步更新 `pnpm-lock.yaml`，不得遗留未同步锁文件。

## OpenAPI 静态契约闭环

任何涉及 `apps/api` 路由路径、参数、请求体或响应 DTO 的变更，完成后必须执行：

1. `pnpm openapi:sync`（导出 `apps/api/dist/openapi.json` 并重新生成 `packages/api-client/src/generated/schema.d.ts`）。
2. `pnpm openapi:check`（确认生成产物与 Git 工作区零漂移）。

## 完成标准

- 所有跨包导入符合上表依赖方向，无反向或跨层引用。
- `pnpm openapi:check` 与 `pnpm check` 通过。
- 涉及架构/模块行为变更时，`apps/web/content/docs/` 已同步且 `pnpm --filter web build` 通过。
