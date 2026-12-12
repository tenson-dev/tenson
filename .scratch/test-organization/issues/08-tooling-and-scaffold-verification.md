# 08: 验证国际化检查器、模块生成及生成后的仓库约束

**What to build:** 工具维护者可以独立运行国际化检查器和生成器的常规测试。执行脚手架端到端验证时，生成后的模块同时接受 Shared、Admin 和仓库级规则检查。（第 3 批 · [用户故事 1、2、11、12、13、16](../spec.md#user-stories)）

**Blocked by:** [06 分开验证仓库架构、Admin 服务器与构建产物](06-architecture-and-admin-runtime.md)

**Status:** resolved

- [x] 为国际化检查器、Plop 生成器和脚手架端到端验证各登记原有用例与运行入口。三个文件的场景各有明确归属，检查器自身的测试与校验实际三语词条的 `pnpm i18n:check` 均保留。
- [x] 常规测试移至对应工具的 `tests`，单独验证检查器和生成器时无需 Docker，不触发会改写当前工作区的端到端生成流程。收集、类型检查与 CI 不再依赖已移走的文件。
- [x] `pnpm test:scaffold-e2e` 通过独立的 Vitest 入口实际生成模块，校准工作区根目录与命令定位，保留路由生成、OpenAPI 同步、重复生成、国际化、Lint 和类型验证。
- [x] 在生成结果上运行 Shared、Admin 和已移至仓库的架构检查，保证新增内容确实纳入检查范围。该流程不与使用同一工作区的其他任务并发运行。
- [x] 核对成功与失败两条路径均恢复运行前的文件内容和临时生成物，不覆盖原有工作。记录用例映射、普通与脚手架验证结果，`pnpm check` 通过。

## Comments

2026-12-12 对比迁移前后的 Vitest 实跑报告，原 14 项的完整标题及断言均保留，新增 1 项检查生成模块的跨工作区约束。三个入口互斥，未新增跳过。

| 原文件 → 新位置                                                                 | 用例与运行入口                                                                                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tooling/check-i18n.test.ts` → `tooling/tests/check-i18n.test.ts`               | `pnpm exec vitest run tooling/tests` 通过 2 项，涵盖 ICU 复数选项及缺失、多余、空白、语法或参数不一致的词条。                                               |
| `tooling/plop/generator.test.ts` → `tooling/plop/tests/generator.test.ts`       | `pnpm --filter @workspace/plop test` 通过 5 项，涵盖新建与复用表、Data Scope、重复生成、非法输入、缺少 Locale 标签和 CLI。                                  |
| `tooling/plop/scaffold.e2e.test.ts` → `tooling/plop/tests/scaffold.e2e.test.ts` | `pnpm test:scaffold-e2e` 通过 8 项。保留重复注册、Data Scope、三语检查、Lint、类型、Shared、Admin 这 7 项，新增 `pnpm exec vitest run tests/architecture`。 |

- Docker 地址不可用时，两个常规入口独立通过。根与 Plop 的 Vitest 和 TypeScript 已收集新路径，CI 保留 `pnpm i18n:check` 检查真实三语词条。`pnpm check` 通过。
- 独占工作树生成订单与文件模块，执行路由生成和 OpenAPI 同步后验证。对比运行前后 Git 差异、未跟踪文件和 DB、Shared、OpenAPI 构建产物的 SHA-256，内容一致。预置的空 `biz` 目录保留。
- 临时在模板中引入违反 ADR-0011 的引用，架构检查准确报告生成的 `apps/api/src/modules/scaffold-orders/service.ts`。失败后源码和预置空目录保留，新增的文件、目录和构建产物均已清理。另行预置同名表单文件时，生成前即停止，文件原样保留。

### 审查复验

复现 `tsr generate` 将已有的空 `_dashboard/draft.tsx` 补全为路由组件。生成前把现有路由一并纳入快照，结束时仅回写内容变化的文件。预置空路由和空 `biz` 目录后，脚手架 8 项通过。另一次在生成后故意触发架构检查失败。两次都确认空路由曾被写入并恢复为 0 字节，既有目录保留、未变化路由的修改时间不变，源码及原有构建文件的 SHA-256 与运行前一致。
