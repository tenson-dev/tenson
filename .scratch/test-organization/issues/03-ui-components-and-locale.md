# 03: 由 UI 包独立验证通用控件与 Locale

**What to build:** 设计系统维护者只运行 UI 包，即可验证通用控件的公开接口、交互、SSR、无障碍和三语表现，无需启动 Admin。（第 2 批 · [用户故事 1、2、7、16](../spec.md#user-stories)）

**Blocked by:** [01 分开运行 DB 纯函数与真实数据库测试](01-db-test-isolation.md)、[02 按业务整理 API 测试并隔离容器初始化](02-api-test-isolation.md)

**Status:** resolved

- [x] 迁移前核对 UI 原有 12 个测试文件及 Admin 中只验证设计系统的 **Locale** 用例，记录参数化场景与环境。将新增的通用控件测试一起纳入清单。
- [x] UI 在同包 `tests` 下按 `components`、`blocks`、`locale` 分组。通用表格按渲染、筛选、行操作和视图状态归档，保留手机号、富文本、日期等控件的行为断言。
- [x] 将纯设计系统语种与无障碍用例整体迁入 UI，原 Admin 套件不再重复收集。覆盖 `zh-CN`、`en-US`、`ja-JP` 的默认标签、显式语种和局部标签覆盖。
- [x] 通过 UI 包公开导出完成验证。Node 环境的 SSR 与 DOM 环境的交互测试均实际执行，UI 未引入业务包依赖，**User** 视图持久化仍由 Admin 验证。
- [x] 同步调整 UI 的收集范围、类型检查及同包测试约定。运行 UI、Admin 相关回归和 `pnpm check`，对照两包迁移前后清单确认跨包转移只计一次。

## Comments

### 迁移核对

迁移前 UI 有 12 个文件、51 项用例，Admin 有 47 个文件、231 项用例。将 Admin 中 9 项纯 **Locale** 和无障碍用例迁入 UI 后，逐项核对 Vitest 展开参数后的完整标题。两个包合计仍为 282 项，无遗漏、重复收集或新增跳过。

- UI 的 `tests/components` 保留原语 13 项，`tests/blocks` 保留复合区块 38 项，其中 DataTable 的渲染、筛选、行操作、视图状态分别为 16、5、1、4 项。
- UI 的 `tests/locale` 验证跨控件三语标签及无障碍名称 9 项。Admin 继续验证 **User** 视图偏好的持久化和 **Impersonation** 期间禁用持久化。

### 验证记录

- `pnpm --filter @tenson/ui test --maxWorkers=2` 通过 13 个文件的 60 项用例。其中 Node 运行 50 项，happy-dom 运行 10 项。
- `pnpm --filter @tenson/admin test --maxWorkers=2` 通过 46 个文件的 222 项用例。
- `pnpm check` 的格式、静态检查、类型检查及多语目录一致性检查均通过。
