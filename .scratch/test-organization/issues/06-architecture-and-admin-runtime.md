# 06: 分开验证仓库架构、Admin 服务器与构建产物

**What to build:** 维护者能分别查出跨工作区约束、后台源码、服务器行为或真实构建产物的问题。没有构建 Admin 时，普通测试仍能执行，显式请求构建验证则报告产物缺失。（第 3 批 · [用户故事 1、2、9、12、15、16](../spec.md#user-stories)）

**Blocked by:** [04 按业务归档 Admin 组件、状态与偏好测试](04-admin-business-tests.md)、[05 在 Shared 包内按模块验证同构规则](05-shared-module-tests.md)

**Status:** resolved

- [x] 逐条盘点 Admin 原有架构和生产服务器两个混合文件中的用例，包括缺少构建产物时提前返回的检查。记录每项原始断言的目标分组和实际前置条件。
- [x] 仓库级 `architecture` 验证依赖方向、共享版本、开发依赖归类、数据库驱动归属和 **Session** 跨包约束。后台源码依赖与术语检查归 Admin，扫描范围仍覆盖生产源码、服务器入口和相应依赖声明。
- [x] 在临时资源上验证静态资源、请求转发及关闭行为的测试归 `server`。不依赖应用构建产物即可运行仓库约束和 Admin 普通测试。
- [x] 把真实 SSR 入口启动和客户端产物检查归入 `build`。分别验证缺少必需产物时失败，使用本次构建后成功，原有断言确实执行。
- [x] 同步更新仓库及 Admin 的定向收集、类型检查、架构说明和相关 CI 步骤。拆分当批即可运行各组检查，原有 CI 覆盖不因迁出 Admin 消失。核对映射并通过 `pnpm check`。

## Comments

### 迁移核对

原 `architecture-boundary.test.ts` 的 8 项与 `prod-server.test.ts` 的 5 项均保留。逐条核对用例名和 TypeScript 语法树中的断言，原 59 处 `expect` 均保留，新增 3 处构建前置检查。仅调整了依赖卫生和认证包归属两项的父级标题。

| 原检查                                                                | 目标文件                                         | 前置条件                                  |
| --------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------- |
| 旧认证包引用、**Session** 实现边界、认证包归属（3 项）                | 根目录 `tests/architecture/sessions.test.ts`     | 应用和包的源码与清单                      |
| Admin 后端依赖禁用、共享版本与开发依赖分类及 DB 驱动归属（2 项）      | 根目录 `tests/architecture/dependencies.test.ts` | 根目录及各工作区清单                      |
| Admin 后端导入、领域术语（2 项）                                      | Admin `tests/architecture/source.test.ts`        | `src` 与 `server.mjs`                     |
| 缓存和静态资源、转发与 SSR 错误、在途请求完成后关闭、超时退出（4 项） | Admin `tests/server/http.test.ts`                | 临时目录与本地随机端口                    |
| 全量产物依赖和客户端脚本（1 项）                                      | Admin `tests/build/bundles.test.ts`              | `dist/client` 存在且有脚本                |
| 生产入口启动、登录页、Source Map 访问限制与 SIGTERM 退出（1 项）      | Admin `tests/build/ssr.test.ts`                  | 真实 `dist/server/server.js` 和客户端资源 |

### 验证记录

- Docker 地址不可用、禁止加载 Testcontainers 且 Admin 未构建时，`pnpm exec vitest run tests/architecture` 通过 5 项，原国际化检查器入口通过 2 项。`pnpm --filter @tenson/admin test` 通过 215 项，含原业务 209 项、源码 2 项及服务器 4 项。
- 未构建时 `pnpm --filter @tenson/admin test:build` 失败，分别指出缺少客户端目录和 SSR 入口。`pnpm build --filter=@tenson/admin` 本次实际构建后，产物扫描与真实服务器测试均通过。此前的 222 个 Admin 用例均只收集一次，无新增跳过。
- 分别用空客户端目录、混入服务端代码的客户端脚本和违规源码导入验证失败路径。移除样例后重新运行构建组，两项均通过。
- 根 Vitest 共 7 项全部通过，包含架构 5 项和国际化检查器 2 项。`pnpm check` 与 `pnpm openapi:check` 通过。CI 的质量检查任务显式运行仓库架构与 Admin 构建验证。

### 审查复验

按 `pnpm-workspace.yaml` 补齐 `tooling/*`，保留根清单、应用与包的原有检查。两个依赖字段共用版本、驱动和共享依赖登记逻辑，仅对生产依赖限制构建和测试工具。分别在 Plop、tsconfig 清单中临时引入违规依赖，6 次验证覆盖两个字段的 `latest` 和驱动归属、生产工具归类与共享版本，均报告对应清单。恢复后仓库架构 5 项通过。
