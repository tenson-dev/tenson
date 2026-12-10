# 04: 将 DataTable 视图状态对齐收口至 packages/ui 接缝内

**What to build:** 在保持 `packages/ui` 完全领域无关的前提下，将叶列 ID 解析、列宽最小/最大边界统一、工具列锚定、至少保留一列数据列可见以及拖拽结束后触发持久化提交全部收入 `DataTable` 区块内部，让 `apps/admin` 彻底停止直接触碰底层表格引擎内部原子并具备端到端的视图持久化生命周期测试。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `packages/ui` 的 `DataTable` 区块提供统一的受控/半受控视图状态接口（整合行密度、列显隐、列顺序与列宽）及在拖拽或视图变更稳定后触发的提交回调，内部统一维护叶列 ID、列宽最小/最大边界（拖拽调节与视图选项弹窗使用完全一致的边界）、工具列锚定与至少保留一列可见规则，且保持零业务/存储/路由依赖
- [ ] 收回仅服务于单一外部调用方的 `packages/ui` 内部工具列与列序辅助导出
- [ ] `apps/admin` 的 `ServerDataTable` 移除对底层 `@tanstack/react-table` 特性与内部 `columnResizing` 原子的直接依赖、移除拖拽最小宽 `0.01` 补丁以及无渲染持久化桥接模块，仅保留负责 **User** / **Impersonation** / 路由作用域键、版本化校验与 `Storage` 容错的薄存储适配器
- [ ] SSR 首帧继续保持默认视图渲染、水合后按当前列定义对齐恢复且零水合告警；**Impersonation** 期间调整与重置仍仅作用于内存状态并在作用域切换时干净复位
- [ ] 在 `packages/ui` 补齐 `DataTable` 视图对齐、宽幅边界与拖拽结束提交单元测试，在 `apps/admin` 通过内存 `Storage` 适配器端到端覆盖恢复、拖拽延迟落盘、重置与 **Impersonation** 隔离生命周期，替换仅测重复列对齐函数的旧单测；同步更新 `packages/ui` 与 `apps/admin` 的 `AGENTS.md`，且 `pnpm check` 与受影响测试全绿
