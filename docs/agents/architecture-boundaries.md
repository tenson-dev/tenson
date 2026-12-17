# 架构与包边界规范

定义本 Monorepo 的单向依赖图与各工作区职责归属。若修改与 `docs/adr/` 中的现有 ADR 冲突，必须显式指出后再决策。

## 单向依赖图（Dependency DAG）

| 工作区                | 允许依赖的内部包                                                                                                | 职责与硬边界                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| :-------------------- | :-------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`     | 无                                                                                                              | **纯类型、常量与同构 Schema 单点真相**：仅允许零传递依赖的纯同构校验库（`zod`），禁止引入 Node/DOM/框架/数据库驱动等环境耦合依赖；持有 `PERMISSIONS`、`DATA_SCOPES`、`DICT_CODES`、`REALTIME_EVENT_TYPES`、共享 Zod Schema、富文本 AST 白名单校验与纯工具函数。                                                                                                                                                                               |
| `packages/db`         | `@workspace/shared`                                                                                             | **数据层独占边界**：详见 `packages/db/AGENTS.md`。                                                                                                                                                                                                                                                                                                                                                                                            |
| `packages/api-client` | 无                                                                                                              | **静态契约产物（ADR-0002）**：`src/generated/schema.d.ts` 由 `apps/api/dist/openapi.json` 生成，禁止手改生成文件；仅维护 `src/index.ts` 客户端工厂。                                                                                                                                                                                                                                                                                          |
| `packages/ui`         | 无                                                                                                              | **领域无关设计系统**：详见 `packages/ui/AGENTS.md`。                                                                                                                                                                                                                                                                                                                                                                                          |
| `packages/metering`   | 无                                                                                                              | **仅服务端**：提供实时配额守卫和用量事件契约，可使用 ioredis 和 drizzle-orm。认证上下文、策略读取和队列生命周期由 API 注入。                                                                                                                                                                                                                                                                                                                  |
| `packages/agent`      | `@workspace/db`、`@workspace/metering`、`@workspace/shared`                                                     | `server` 使用 Drizzle 和 ioredis；`client` 与 `ui` 不引入服务端依赖；`testing` 仅用于测试。无根导出。                                                                                                                                                                                                                                                                                                                                         |
| `apps/api`            | `@workspace/agent/server`、`@workspace/db`、`@workspace/metering`、`@workspace/shared`                          | **独立 Hono 后端**。认证与业务入口统一通过 Hono OpenAPI 声明，原生密码与 **Session** 由 `modules/sessions` 管理，PostgreSQL 是 **Session** 的权威存储。详见 `apps/api/AGENTS.md`。                                                                                                                                                                                                                                                            |
| `apps/admin`          | `@workspace/agent/client`、`@workspace/agent/ui`、`@workspace/api-client`、`@workspace/shared`、`@workspace/ui` | **独立 TanStack Start 后台**。通过生成客户端访问认证和业务 API。详见 `apps/admin/AGENTS.md`。                                                                                                                                                                                                                                                                                                                                                 |
| `apps/web`            | 无                                                                                                              | **Fumadocs 文档站（ADR-0007）**：文档源文件位于 `content/docs/`，加载器已启用 `slugsPlugin`、`lucideIconsPlugin`、`statusBadgesPlugin`；新增文档页须配置有效 Lucide `icon` frontmatter（构建零 Unknown icon 警告）并同步首页 `QUICK_DOCS`；预览外链走 `VITE_ADMIN_URL` / `VITE_API_REFERENCE_URL` 覆盖；`start` 脚本中 `--config ../../serve.json` 相对 `.output/public` 解析，勿改路径；变更架构、权限模型或核心功能模块时同步更新对应文档。 |

## 依赖与检查入口

- `tests/architecture/workspaces.ts` 定义依赖方向。变更边界时同步上表与矩阵，增删依赖后更新 `pnpm-lock.yaml`。构建、样式和测试工具放在 `devDependencies`，`@workspace/tsconfig` 仅供开发使用。
- `pnpm architecture:check` 并行运行根目录与应用的架构测试，无需 Docker。清单与源码导入共用依赖矩阵。跨包使用公开导出，生产代码与测试实现分开。
- `@testing-library/*`、`msw`、`openapi-msw` 和 `eventsource-parser` 仅供测试使用。`pluralize`、`change-case` 和 `ts-morph` 归 `tooling/plop`。这些库都声明在 `devDependencies` 中。防抖统一使用 `@tanstack/pacer-lite`。
- 通用写法由 `oxlint.config.ts` 约束。需要结合运行环境或文件用途判断的写法由 `tests/architecture/standard-library.ts` 检查，扫描范围包括应用、包的源码及测试、Admin SSR 入口和 `tooling/`。新增规则时在 `source.test.ts` 同时覆盖违规与合法写法。
- TypeScript 检查 API 模块内的 Zod 契约、Drizzle 行类型和 Admin 的 OpenAPI 组件。对至少两个字段的手写导出对象，按字段集合和双向可赋值性筛选。同名或已确认的业务别名重复时阻断，其他同形类型仅提示核对。动态导入和 Tailwind 类名只检查能静态识别的写法。
- `pnpm check` 包含格式、零警告 Lint、架构、类型和三语词条检查。`pre-push` 将这五项与 `pnpm openapi:check` 并行执行。
- 本地 Git 钩子在创建分支和提交时检查名称，架构测试复查当前分支。CI 校验 PR 来源分支。直接推送 `develop` 仅执行快速检查。PR 与 `main` 通过 `pnpm test` 运行架构测试。
- 验证生产产物时先运行 `pnpm build`，再执行 `pnpm test:build` 检查 Admin 客户端、SSR 入口、Web 预渲染页面和搜索索引。

## 国际化归属

- `@workspace/shared/i18n` 提供纯偏好解析与共享领域词条，三个语种独立导出。`apps/admin` 按语种懒加载界面词条，通过 React `use-intl` 消费。
- `apps/api` 持有错误、通知、邮件、Excel 与运维等服务端词条，使用 `use-intl/core` 按请求或任务翻译。`packages/ui` 独立维护原语标签，并从页面 `lang` 继承语种。
- `pnpm i18n:check` 校验三语 Key 集合与 ICU 占位符。

## 契约与文档

- 变更 API 路径、参数、请求体或响应 DTO 后运行 `pnpm openapi:check`。它先生成 `apps/api/dist/openapi.json` 和 `packages/api-client/src/generated/schema.d.ts`，再与 Git 索引比对。生成文件与接口变更一同维护。
- 架构或模块行为变化时，同步 `apps/web/content/docs/` 并运行 `pnpm --filter web build`。
