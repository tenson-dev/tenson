# 04: 按业务归档 Admin 组件、状态与偏好测试

**What to build:** 后台开发者可以在 Admin 单独验证表单、权限、列表和地区偏好。组件与状态测试按业务查找，通用控件行为由 UI 包负责。（第 2 批 · [用户故事 1、2、8、16](../spec.md#user-stories)）

**Blocked by:** [03 由 UI 包独立验证通用控件与 Locale](03-ui-components-and-locale.md)

**Status:** ready-for-agent

- [ ] 核对 Admin 原有 47 个文件的去向。扣除已移交 UI 的 1 个以及由后续架构与服务器工单负责的 2 个混合文件，本单以其余 44 个文件为起点，逐项登记用例、运行环境和跳过状态。
- [ ] 业务组件按现有主题归入 `components`，状态、请求与表格偏好归入 `lib`，地区偏好与词条行为归入 `i18n`，跨场景的测试准备逻辑归 `support`。同一主题下区分交互与 SSR 行为。
- [ ] 定向验证表单绑定、**Permission** 守卫、业务表格和日志日期筛选。按 **User** 保存、重置视图及 **Impersonation** 的隔离规则保留原有断言，真实浏览器刷新由 Playwright 验证。
- [ ] 无 Docker 时能运行迁移后的普通用例。Node 和 DOM 环境与迁移前一致，类型检查和 Lint 覆盖新目录，生产 JSX 约束仍然生效。
- [ ] 更新 Admin 测试约定。整包测试仍收集尚待拆分的架构与服务器检查，核对迁移前后用例映射并通过 `pnpm check`。
