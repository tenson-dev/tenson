# 02: 流式 Excel 引擎与用户管理同步导出（≤ 5,000 行）

**What to build:** 后台 **User** 在「用户管理」页面点击导出按钮时，系统根据当前列表筛选条件与操作者自身的 **Data Scope** 统计匹配行数；在 5,000 行以内直接通过流式响应下载排版清晰、已自动完成 **Dictionary** 中文标签翻译且手机号默认脱敏的 `.xlsx` 文件，并将导出行为记入 **Audit Log**。同时沉淀声明式 ExcelJS 读写映射引擎，供后续异步 **Export Job** 与批量导入工单直接复用。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 在 `pnpm-workspace.yaml` 的 `catalog:` 中登记 `exceljs` 并在 `apps/api` 引用 `catalog:`；在 `@workspace/shared` 的 **Permission** 目录新增 `system:user:export`（挂在「用户管理」菜单下）并确保幂等种子可同步写入
- [ ] 在 `apps/api` 封装可复用的 ExcelJS 声明式列映射与流式写入引擎：支持多级表头、基础表头与列宽样式、联动 Spec 04 **Dictionary** 服务执行「系统编码 ↔ 中文标签」双向翻译（支持导入反查与导出正查）以及字段格式化/脱敏钩子（默认按掩码输出手机号等敏感字段）；导出底层使用 ExcelJS `WorkbookWriter` 流式输出避免整表常驻内存
- [ ] 在 `apps/api` 新增 **User** 导出端点（二进制流式响应遵守 ADR-0002 挂载在原生 Hono 路由，经 `runtime.protect()` 校验 `system:user:export` **Permission**、限流与 **Audit Log**）：
  - 严格复用与用户列表一致的筛选条件（关键字、手机号盲索引、部门子树、状态、排序）及 `buildDataScopeFilter` 行级 **Data Scope** 约束，先统计待导出行数并预留清晰阈值分流接缝（`≤ 5,000` 同步流式导出；`> 5,000` 交由工单 03 接入异步 **Export Job**）
  - 同步返回 `.xlsx` 二进制流（带 RFC 5987 安全中文 `Content-Disposition` 文件名），手机号通过字段密钥环解密后默认按掩码导出（绝不默认导出明文），状态等枚举通过 **Dictionary** 翻译为中文标签
- [ ] 在 `apps/admin`「用户管理」页面工具栏新增导出按钮（使用 `<Can permission="system:user:export">` 守卫），点击后携带当前 URL 筛选/排序参数请求导出接口并触发浏览器文件下载（含加载态与失败提示）
- [ ] 编写单元测试（ExcelJS 声明式列映射、多级表头、**Dictionary** 正反向翻译、非法字典值处理与手机号默认掩码规则）与后端集成测试（Testcontainers PostgreSQL 17 + Redis 7）：使用 ExcelJS 真实解析返回的 `.xlsx` 二进制流，验证只包含操作者 **Data Scope** 内记录、筛选条件生效、中文状态标签正确、手机号已脱敏、无 **Permission** 返回 `403` 且写入 **Audit Log**；确保 `pnpm check`、`pnpm openapi:check` 与受影响工作区测试通过
