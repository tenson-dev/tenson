# 01: 视图设置弹层、行密度与列显隐持久化主干

**What to build:** 为后台全部 `ServerDataTable` 列表打通视图设置与本地持久化的首条端到端主干：**User** 在任意服务端分页列表工具栏打开升级后的「视图设置」弹层，即可在「紧凑 / 默认 / 宽松」三档行密度间切换、勾选隐藏或显示业务列（系统阻止隐藏全部数据列，并保护不可隐藏的系统工具列）、直观识别当前是否已应用自定义视图，并一键「重置视图」恢复默认布局；所有调整按当前 **User** 与页面路由维度直接持久化到浏览器 `localStorage`，刷新页面或跨路由返回后无水合警告地自动恢复，**Impersonation** 期间仅在当前页面内存态生效、不写入本地存储，遇到损坏缓存或受限存储环境时静默降级。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `@workspace/ui` 的 `DataTable` 保持向后兼容的前提下支持受控与非受控 `density`（`density` / `defaultDensity` / `onDensityChange`），并将当前密度、更新回调与 `onResetView` 暴露给内部上下文，切换密度时同步更新表格行间距样式与虚拟滚动行高估算。
- [ ] `@workspace/ui` 的 `DataTableViewOptions` 升级为基于 `Popover` 的「视图设置」面板：包含 `SegmentedControl` 三档行密度切换（配对无障碍标题）、`<ScrollArea>` 包裹的列显隐列表（每个 `Checkbox` 带显式 `id` 并与 `<label htmlFor>` 配对）以及底部「重置视图」操作；当仅剩最后一个可见数据列时阻止继续隐藏。
- [ ] 当表格存在非默认自定义视图状态时，工具栏「视图设置」触发按钮展示轻量自定义状态标识；点击「重置视图」立即恢复默认列显隐、列固定与行密度，并触发重置通知。
- [ ] 补齐 `DataTableLabels` 中/英/日三语新增文案（密度、紧凑/默认/宽松及无障碍标签），面向业务操作者的文案不暴露 `localStorage` 等技术术语。
- [ ] `apps/admin` 实现面向 `localStorage` 的视图偏好读写与对账模块（不预留额外可插拔存储抽象层），Key 按命名空间、Schema 版本号、当前 **User** ID 与表格标识隔离；在服务端渲染（SSR）与客户端首帧 Hydration 期间严格使用默认值，挂载后再恢复本地偏好，零水合漂移。
- [ ] `ServerDataTable` 默认启用视图偏好持久化，支持可选 `preferenceKey`（省略时默认取当前静态路由路径）、`persistPreferences`（默认开启）与 `defaultDensity`；当当前 **Session** 处于 **Impersonation** 状态时仅内存态生效，不写入也不清空 `localStorage`。
- [ ] 本地偏好读取具备防御性对账：遇到版本号不匹配、损坏 JSON、隐私模式或存储配额异常时静默降级为默认值；对账清洗不存在的列 ID、剥离不可隐藏列的隐藏标记、防止全部数据列被隐藏；执行「重置视图」时删除对应 `localStorage` 条目。
- [ ] 在 `apps/admin` 的 Vitest Node 测试套件中补齐视图偏好存储与对账契约测试（覆盖正常读写、多 **User**/多表隔离、**Impersonation** 不写回、损坏与异常降级、不可隐藏列与至少留一列保护、重置清除）以及 `ServerDataTable` / `DataTable` 的 SSR 渲染契约测试，且 `pnpm check` 与受影响工作区测试全部通过。
