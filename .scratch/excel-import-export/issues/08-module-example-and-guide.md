# 08: 第二模块接入示例与指南

**What to build:** 二次开发者照着接入指南，能为同一个项目样例分别启用仅导入、仅导出或两者同时启用。样例实际走通上传、事务、独立 Worker、导出中心和下载，生产应用只包含正式模块。（用户故事 1、2、3、4、5、22、23、26、30）

**Blocked by:** 02: 错误报告与隐私, 03: 项目跳过与更新, 06: 用户表导出与批量操作, 07: 历史导出文件授权

**Status:** resolved

- [x] 沿用工单 03 的项目样例，补齐授权计数、稳定排序、按范围分批查询、标准列和页面列映射。通过同一个装配工厂在注册中间件前注入定义，由定义生成路由、导入专用方法与完整路径清单、HTTP 和独立 Worker 的导出注册表。
- [x] 分别装配三种组合。真实 HTTP 请求确认只开放已注册入口，未启用导入的模块不享有专用限额。仅导入及同时启用时验证超过 2 MiB 的有效上传、10 MiB 单文件与 11 MiB 总包边界、策略权限和事务回滚。用同一导入人的不同模块入口验证报告不能交叉签发。
- [x] 仅导出及同时启用时，用项目筛选、已选记录和列映射读回同步文件。调低阈值，由 HTTP 持久化项目 **Export Job**，从同一测试定义独立构造 Worker 完成任务，不依赖 HTTP 进程临时注册。经真实任务列表、导出中心展示逻辑和业务下载入口验证三语模块名、结果、行列顺序及文件归属。
- [x] 项目定义、独立权限、业务类型、三语目录、隔离数据库表及测试宿主均由测试支持层提供，生产 `PermissionCode`、`ExportBizType` 和静态路由保持封闭。保留已注册的附件示例，检查生产迁移、种子、菜单、权限目录、在线 `/doc`、静态 OpenAPI、生成客户端与 Admin 产物均不含 Excel 项目样例。
- [x] 用同一所有者验证错误报告与导出文件只能从对应业务入口下载。即使拥有文件列表和下载权限，仍不能从普通附件列表、详情和通用下载入口取得这两类文件，也不能绑定它们。实际下载普通附件，确认关联授权与清理仍遵守原规则。
- [x] 指南并列展示用户管理和项目样例的最少声明。讲清导入列、字典、关联值、匹配规则、权限、预检与事务复核，以及导出映射、筛选、**Data Scope**、注册和页面操作。说明何时只需接入一侧，示范复用通用弹窗、文件传输、任务和导出中心，新模块无需改动引擎，Worker 和导出中心无需添加按模块判断的分支。
- [x] 指明共享契约、API、Admin 与通用 UI 的边界。三语文档更新 POST 导出、跨页勾选及下载授权，区分 Excel 托管文件与普通附件的上传、来源和回收方式。首版不接入 Plop，不增加独立 Excel 包、任务中心、文件服务或生产项目功能。
- [x] 核对生产静态 OpenAPI 与在线 `/doc` 一致。检查生成客户端类型是否覆盖模板二进制响应、导入 multipart 请求与 422 明细、导出 JSON 请求与 200 文件流或 202 任务，以及任务列表中的可空失败码。执行 `pnpm openapi:sync` 和 `pnpm openapi:check` 验证无漂移。
- [x] 按指南复核三种装配。`pnpm check` 通过且 zh-CN、en-US、ja-JP 词条与 ICU 参数一致。分别运行 `pnpm test:unit` 和 `pnpm test:integration`，以真实 HTTP、数据库回读和 RustFS 工作簿为验收依据。
- [x] 运行 `pnpm build` 后用 `pnpm test:build` 检查 Admin 与文档站产物。使用同源 Admin、API、独立 Worker 和私有存储运行相关 `pnpm test:e2e` 用例，在用户管理验证跨页选择、四种导出组合和各下载入口，实际下载并解析文件。

## Comments

[项目模块集成测试](../../../apps/api/tests/integration/excel/projects.test.ts) 按[接入指南](../../../apps/web/content/docs/storage-and-excel-io.mdx) 分别挂载仅导入、仅导出和两侧同时启用的定义，验证真实上传、任务列表、独立 Worker 及 RustFS 文件。通过[静态契约检查](../../../apps/admin/tests/architecture/excel-contract.test.ts)和[产物检查](../../../apps/admin/tests/build/bundles.test.ts)核对示例隔离。

在同源 Admin、API、独立 Worker 和私有存储下，21 项相关浏览器用例全部通过。调整 `SYNC_EXPORT_MAX_ROWS`，分别在同步和后台两种阈值下读回四种导出组合，并逐语种核对用户模板、错误报告和新增结果。

全仓验证使用 `pnpm check`、`pnpm openapi:check`、`pnpm test:unit`、`pnpm test:integration`、`pnpm build` 和 `pnpm test:build`。保留现有 Plop 路由注册入口，5 项脚手架回归均通过。
