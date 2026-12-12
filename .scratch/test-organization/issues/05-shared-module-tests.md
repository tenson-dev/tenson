# 05: 在 Shared 包内按模块验证同构规则

**What to build:** 共享包维护者可以仅运行 Shared 验证校验规则、领域常量、词条与纯工具行为，保持现有同构依赖方向。（第 2 批 · [用户故事 1、2、11、16](../spec.md#user-stories)）

**Blocked by:** [01 分开运行 DB 纯函数与真实数据库测试](01-db-test-isolation.md)、[02 按业务整理 API 测试并隔离容器初始化](02-api-test-isolation.md)

**Status:** resolved

- [x] 按当前分支核对原有 11 个测试文件，登记完整用例、参数与跳过状态。按现有模块迁移，保留 **Locale**、**System Setting**、校验、文件、富文本、脱敏和树结构等行为覆盖。
- [x] 测试与生产源码分开，延续公开接口和模块职责。Shared 的运行时依赖和构建入口不包含测试代码，不新增对应用、DOM、数据库或服务端框架的依赖。
- [x] 包内收集、类型检查与 Lint 覆盖新位置。脱离 Docker 和应用构建产物，单独运行 Shared 及其语种、设置相关测试均通过。
- [x] 对照迁移前后的用例名和参数，确认没有丢失、重复或新增跳过。原有供脚手架验证使用的 Shared 定向运行入口有效，`pnpm check` 通过。

## Comments

2026-12-12 用 Node 26.8.2 和 Vitest 5.1.2 对照原始收集清单和迁移前后的 JSON 报告。按完整标题、展开后的参数与执行状态逐项核对，11 个文件共 60 项全部通过，无遗漏、重复或跳过。

- 语种入口按偏好行为命名为 `i18n/preferences`，21 项。设置注册表 `settings/registry` 保留 5 项。其余 9 个主题保留原名，分别覆盖 Excel 2 项、文件 4 项、实时事件 3 项、脱敏 6 项、富文本 5 项、共享契约 4 项、Sentry 客户端 3 项、Sentry 脱敏 4 项和树结构 3 项。
- 迁移前使用仓库根入口运行 Shared 时，11 个文件均在收集阶段报错。分别解析的 Vitest 对应两个不同版本的 Node 类型依赖。仅将 Shared 的开发依赖 `@types/node` 对齐至仓库 catalog 后，包内和根入口均通过。运行时依赖仍只有 Zod。
- 在 Docker 地址不可用、Admin 和 Web 尚未构建时，`pnpm --filter @workspace/shared test`、`pnpm exec vitest run --root packages/shared` 各通过 60 项，单独运行语种与设置通过 26 项。锁文件冻结安装、Shared 构建、类型检查、Lint 和 `pnpm check` 均通过。
