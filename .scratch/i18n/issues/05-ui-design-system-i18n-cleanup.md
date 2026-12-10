# 05: `@workspace/ui` 组件库硬编码收口与 `<html lang>` 自动继承

**What to build:** 清理 `@workspace/ui` 设计系统中的全部中英混杂与不可覆盖硬编码文案，在不引入 `use-intl` 或任何业务依赖的前提下，使所有日历、日期/时间、弹窗、树选择、富文本与无障碍提示在 `zh-CN`、`en-US`、`ja-JP` 下开箱自动跟随页面语言渲染，同时保持全量 `labels` 覆写能力。

**Blocked by:** 01: i18n 基础契约、偏好双层存储与热切换主干

**Status:** ready-for-agent

- [ ] 移除 `@workspace/ui` 中日历、日期选择器、日期输入与时间输入组件硬编码的 `locale = "zh-CN"` 默认值，使其未显式传参时自动继承 `<html lang>`（经由 `@ui-sdk/core` 的 `pageLocale`），同时继续支持显式传入 `locale`；中文日期尾部「日」裁剪与数字/日期格式化保持三语表现正确。
- [ ] 补齐并统一复合区块的三语支持：`DateTimePicker` 补齐 `ja-JP` 文案并支持 BCP 47 前缀归一化；`ConfirmDialog` 将「确认」「取消」与原本不可覆盖的「处理中...」全部收口为三语默认 + 可覆写属性；`DeptTreeSelect` 将搜索占位、「展开/折叠子部门」「停用」「全部部门」「未找到匹配部门」全部收口为三语默认 + `labels` 覆写；`RichTextViewer` 支持透传 `locale` 并将空内容提示三语化；`DataTable` 与 `RichTextEditor` 兼容规范化后的 `zh-CN` / `en-US` / `ja-JP` 输入。
- [ ] 清理基础组件中的硬编码中英文文案与无障碍标签（含对话框/抽屉/轻提示关闭按钮、加载提示、步进按钮、密码显示切换、分页、面包屑、侧边栏开关、轮播、代码块复制与命令面板搜索占位等），统一按页面/传入 `locale` 从轻量内置 `zh-CN`/`en-US`/`ja-JP` 回退表读取并开放覆写属性。
- [ ] `apps/admin` 的 `ServerDataTable` 及业务封装组件将当前激活 **Locale** 透传至 `@workspace/ui` 复合组件，且 `@workspace/ui` 包清单保持零 `use-intl` 与零业务包依赖。
- [ ] 扩展 `apps/admin` 侧基于 `renderToStaticMarkup` 的 SSR 与无障碍契约测试，覆盖 `zh-CN` / `en-US` / `ja-JP` 三语渲染及 `labels` 覆写验证，确保 `packages/ui` 与 `apps/admin` 的类型检查、`oxlint` 与测试全绿。
