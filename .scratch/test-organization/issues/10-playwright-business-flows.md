# 10: 按业务组织 Playwright 回归并保留串行流程

**What to build:** 浏览器测试维护者可以按业务单独复现失败。依赖同一批数据的操作仍按顺序完成，独立场景无需等待其他测试文件创建数据。（第 4 批 · [用户故事 2、8、14、16](../spec.md#user-stories)）

**Blocked by:** [09 统一六个测试入口并核对收集范围](09-test-command-contracts.md)

**Status:** ready-for-agent

- [ ] 以原有 9 个 Playwright 文件为盘点起点，按完整标题、浏览器项目、登录身份、初始数据、串行关系和清理动作记录场景。逐项确认综合回归和列表边界文件中的独立用例去向。
- [ ] 在根级 `e2e` 按业务归档，使用 `*.spec.ts`，保留共用的 `helpers`。核对 **Session**、**Department**、**Role**、**Data Scope**、**User**、**Notice**、**System Setting**、表格、导出、监控及地区偏好等场景。
- [ ] 共用前置数据且有顺序依赖的步骤留在同一流程，保持原有登录、串行与清理语义。独立业务组在同源服务栈上单独运行时不依赖其他文件的执行顺序。
- [ ] 验证 API 测试服务仍可启动。定向运行 **Notice** 撤回与重发、表格刷新恢复、跨 **User** 隔离及 **Impersonation** 等场景，保留语种和 **Time Zone** 前置条件。
- [ ] 核对 Playwright 收集清单和参数，运行完整 `pnpm test:e2e` 并检查清理结果。确认无遗漏、重复或新增跳过，`pnpm check` 通过。
