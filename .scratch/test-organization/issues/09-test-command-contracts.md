# 09: 统一六个测试入口并核对收集范围

**What to build:** 开发者可以根据运行环境选择测试命令。每个入口都能说明实际执行了哪些用例，常规测试完整覆盖独立规则和容器集成行为。（第 3 批 · [用户故事 2、3、5、6、7、9、10、12、13、15、16](../spec.md#user-stories)）

**Blocked by:** [07 独立验证官网架构、文档、搜索和预渲染](07-web-docs-search-and-build.md)、[08 验证国际化检查器、模块生成及生成后的仓库约束](08-tooling-and-scaffold-verification.md)

**Status:** resolved

- [x] 沿用 pnpm、Turborepo、Vitest 和 Playwright。根命令编排工作区套件，保留定向运行能力。核对任务输入、依赖和缓存，测试变更和构建产物变化能触发相应验证。
- [x] `pnpm test:unit` 在无 Docker 且无 Admin、Web 构建产物时通过。实际覆盖普通业务逻辑、Node 与 DOM 组件、静态架构、国际化检查器及生成器常规测试。
- [x] `pnpm test:integration` 只运行 API 和 DB 的真实服务场景。按完整用例名、工作区和参数比较，普通与集成两组交集为空，`pnpm test` 恰好执行两组并集，仓库级和工具检查均在其中。
- [x] `pnpm test:build` 只验证 Admin 和 Web 本次构建。分别在产物存在与缺失时实际运行，确认缺失不会被跳过或被旧的成功缓存遮蔽。
- [x] `pnpm test:e2e` 仅收集 Playwright 业务流程，`pnpm test:scaffold-e2e` 仅启动生成器端到端流程。两类流程均不被常规命令隐式触发，脚手架主动复核生成代码的回归场景单独核算。
- [x] 逐一记录六个入口的用例范围和验证结果，核对拆分后的工作区仍可单独运行。CI 使用相应命令时保留现有运行条件与并发限制，`pnpm check` 通过。

## Comments

### 运行入口与收集范围

按工作区、文件、Vitest 完整标题与展开参数比对执行报告，保留同名用例的出现次数。脚手架在生成模块后主动执行的回归不计入常规测试。

| 入口                     | 收集范围                                                                              | 项数 |
| ------------------------ | ------------------------------------------------------------------------------------- | ---: |
| `pnpm test:unit`         | Admin 215、API 80、UI 60、Shared 60、Web 10、DB 7、仓库架构 5、国际化检查器 2、Plop 5 |  444 |
| `pnpm test:integration`  | API 168、DB 15，使用真实 PostgreSQL、Redis 或 RustFS                                  |  183 |
| `pnpm test`              | 上述两组的并集，API 和 DB 分别通过包内 `test` 一次运行两个项目                        |  627 |
| `pnpm test:build`        | Admin 服务器与产物 2、Web 预渲染与索引 5                                              |    7 |
| `pnpm test:e2e`          | Playwright 的 Chromium 业务场景                                                       |   41 |
| `pnpm test:scaffold-e2e` | Plop 生成流程，含生成后的 Shared、Admin 与仓库架构检查                                |    8 |

### 编排与验证

- Turbo 的普通组使用 API 和 DB 的 `test:unit`，其余工作区复用 `test`。保留上游库的构建依赖，逐任务检查默认输入包含测试和辅助文件。仓库规则跨工作区读取文件，容器和产物验证依赖运行环境，这些任务均不复用测试结果缓存。
- CI 在工作区构建后执行 `pnpm test:build --concurrency=1` 与 `pnpm test --concurrency=1`。质量检查任务保留真实词条校验和脚手架验证，仓库与国际化检查器的常规用例只在常规套件执行一次。
- `pnpm test:e2e --list` 的 41 项与迁移前清单逐项匹配，实际浏览器回归归工单 10。脚手架专用配置只收集 8 项，工单 08 已验证真实生成和恢复流程。
- 指定不可用的 Docker 地址并禁止加载 Testcontainers，在没有 Admin 或 Web 产物时运行普通组，444 项通过。首次运行中 Plop 的两项在本机高负载下超过默认 5 秒，首次重试还剩一项超时。继续使用原超时和断言重跑后全部通过。
- 容器集成组 183 项通过。单独执行 `pnpm test --concurrency=1` 的 10 个 Turbo 任务均未命中缓存，627 项全部通过。三份报告逐条比对，普通组和集成组交集为空，合并前后每个用例出现次数一致。
- 无产物时 `pnpm test:build` 的 7 项均明确失败。强制构建 Admin 和 Web 后 7 项通过。临时移走 Admin 的 `dist/server/server.js` 和 Web 的 `.output/public/api/search`，使用相同命令验证，仅对应的两项失败。恢复两个文件后再次通过 7 项。
- 临时在 Admin 的 `tests/lib` 新增文件，确认 Turbo 的 `@tenson/admin#test` 输入和任务哈希变化，删除该文件后哈希恢复原值。`pnpm check` 与 `pnpm openapi:check` 通过。

### 审查复验

Plop 常规测试读取 DB、API 和 Admin 文件，因此 `@tenson/plop#test` 不复用测试结果缓存。分别运行 `pnpm test:unit --dry=json` 和 `pnpm test --dry=json`，两份任务图均显示 `cache: false` 并保留 `^build`。Plop 定向测试 5 项通过。
