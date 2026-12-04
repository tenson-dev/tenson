# Spec 08: 对象存储与流式 Excel 导入导出引擎

**Status:** ready-for-agent
**Depends on:** 04-system-dictionaries-configs-notices, 06-realtime-sse-and-monitor, 07-async-jobs-and-scheduler
**Related ADRs:** ADR-0001, ADR-0004

## Problem Statement

企业中后台高频面临业务附件上传、受控文件下载以及大批量表格数据导入与导出需求。若让所有文件流量直接穿过 Node.js API 中转，会迅速耗尽内存与带宽；若直接暴露对象存储公网桶 URL，又会造成导出敏感数据（如人员清单、业务订单）被越权传播；而在主线程中同步导出数万行 Excel 还会导致 API 响应阻塞甚至进程 OOM。

## Solution

基于 AWS S3 协议（`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`）构建统一对象存储模块，兼容本地 RustFS 与生产阿里云 OSS / Cloudflare R2 / AWS S3，全程采用**私有桶 + 后端受控短期预签名 URL** 模式；基于 ExcelJS 构建通用流式导入导出引擎，支持 Zod 逐行校验与错误行报告回传、联动 Spec 04 **Dictionary** 实现编码与中文标签双向翻译；数据量在 5,000 行以内同步流式响应，超过 5,000 行自动转交 Spec 07 的 BullMQ 后台创建 **Export Job** 流式上传私有桶，完成后经 Spec 06 的 SSE 实时通知目标 **User** 受控下载，并注册内置 **Scheduled Job** 自动清理超过 7 天的过期导出文件。

## User Stories

1. 作为后台 **User**，我希望在业务表单中上传附件时前端通过后端签发的短期预签名 PUT URL 直接上传至对象存储（RustFS/S3），并在上传完成后向后端确认元数据入库，以便大文件传输不阻塞 API 进程。
2. 作为安全管理员，我希望对象存储 Bucket 默认完全私有，后端签发上传预签名时严格校验文件 MIME 类型白名单、后缀与大小上限，下载文件时必须经由后端校验 **Permission** 与归属 / **Data Scope** 后才签发短期有效的预签名 GET URL，以便彻底杜绝敏感文件通过永久公网直链泄露。
3. 作为后台 **User**，我希望在支持导入的模块（首期以用户管理作为标杆）一键下载标准 Excel 导入模板，并在上传填好的表格后由服务端逐行使用 Zod 校验并自动将字典中文标签反向翻译为系统编码，以便快速批量录入数据。
4. 作为后台 **User**，当上传的导入表格中存在部分格式错误行（如重复用户名、非法手机号、未知部门或字典值）时，我希望系统清晰返回行号、字段名与错误原因报告（支持下载带批注/错误列的失败行报告），且不写入脏数据，以便精准修正后重新导入。
5. 作为后台 **User**，当我在列表页按当前筛选条件与自身 **Data Scope** 导出 5,000 行以内的数据时，我希望浏览器直接流式下载排版美观、已自动完成 **Dictionary** 中文翻译的 `.xlsx` 文件，以便即点即得。
6. 作为后台 **User**，当我要导出超过 5,000 行（例如 20,000 行）的大批量数据时，系统自动将其转为后台异步 **Export Job** 并在页面提示已进入后台导出，待后台流式生成并上传至私有对象存储后，我在 2 秒内收到浏览器 SSE 完成提醒并可一键受控下载，以便海量导出不卡顿、不超时。
7. 作为后台 **User**，我希望在“我的导出记录”列表中查看自己发起的 **Export Job** 状态（排队中、生成中、已完成、失败、已过期）、行数与过期倒计时，且我只能查看和下载属于自己的导出文件，以便随时找回近期导出文件并保障隔离。
8. 作为运维管理员，我希望系统内置一个默认启用的 **Scheduled Job**，每日定时扫描并删除对象存储中已超过保留期（默认 7 天，可通过 **System Config** 调节）的过期导出文件并更新任务记录状态，以便对象存储空间不会无限膨胀。
9. 作为合规负责人，我希望所有导出行为都严格受当前 **User** 的 **Data Scope** 约束、敏感加密字段（如手机号）默认按掩码导出，且每一次导入与导出操作均写入 **Audit Log**，以便防止借导出绕过数据权限或批量拖库。

## Implementation Decisions

- **统一对象存储服务（`apps/api` & `@workspace/db`）**：
  - 建表 `sys_files`（`id BIGINT IDENTITY`、`object_key TEXT UNIQUE NOT NULL`、`original_name`、`mime_type`、`size_bytes BIGINT`、`biz_type`、`status` 待确认/已落盘/已清理、`dept_id BIGINT NOT NULL`、`created_by TEXT NOT NULL REFERENCES "user"(id)`、`expires_at TIMESTAMPTZ`、`created_at TIMESTAMPTZ`）。
  - 封装 S3 客户端服务（通过环境变量无缝切换 RustFS / OSS / R2 / AWS S3，支持 `S3_FORCE_PATH_STYLE`）；文件上传、流式下载等二进制交互保留在原生 Hono 路由上（遵守 ADR-0002）。
  - 上传流程：客户端请求预签名 → 服务端校验 **Permission**、MIME 白名单与大小上限 → 生成不可猜测的随机对象键与待确认记录 → 返回短期预签名 PUT URL（如 5 分钟有效）→ 上传完成后调用确认接口核验对象存在性与真实字节大小（`HeadObject`）并标记落盘。
  - 下载流程：校验 **Permission**、记录未过期以及归属 / **Data Scope** → 签发短期预签名 GET URL（如 5 分钟有效，附带 `Content-Disposition` 安全下载文件名），绝不返回公开桶永久地址。
- **流式 Excel 导入导出引擎与 Export Job（`apps/api` & `@workspace/db`）**：
  - 建表 `sys_export_jobs`（`id BIGINT IDENTITY`、`biz_type`、`file_name`、`query_params JSONB`、`status` 排队/处理中/完成/失败/已过期、`total_rows INT`、`file_id BIGINT REFERENCES sys_files(id)`、`error_message TEXT`、`created_by TEXT NOT NULL REFERENCES "user"(id)`、`expires_at TIMESTAMPTZ`、`created_at`、`finished_at`）。
  - 基于 ExcelJS 封装声明式列映射配置（支持多级表头、基础样式、关联 **Dictionary** 自动执行“编码 ↔ 标签”双向翻译与脱敏格式化）。
  - **导出分流规则**：先在当前 **AuthzContext** 的 `buildDataScopeFilter` 约束下统计待导出行数；≤ 5,000 行使用 ExcelJS `WorkbookWriter` 同步流式返回 `.xlsx`；> 5,000 行创建 `sys_export_jobs` 记录并投递至 BullMQ 异步导出队列，由 Worker 分批游标查库 + 流式写入并上传至私有对象存储，完成后更新记录并通过 Spec 06 的 Redis Pub/Sub 向 `created_by` 推送 `export.completed` SSE 事件。
  - **导入引擎**：流式解析上传的 `.xlsx`（限制最大行数与文件体积防 Zip Bomb），逐行结合 Zod v4 Schema 与字典反向映射校验；支持返回结构化错误清单与可下载的错误明细表；全部校验通过后按事务分批落库并触发相应缓存失效与 **Audit Log**。
  - **过期清理**：在 Spec 07 处理器注册表中注册内置 `cleanup-expired-exports` 处理器（默认每日运行），清理已过期的 `sys_export_jobs` 与 `sys_files` 对应 S3 对象（默认保留天数读取 **System Config**，兜底 7 天）。
- **标杆业务落地与前端交互（`apps/admin`）**：
  - 首期以“用户管理”作为完整导入导出标杆（模板下载、批量导入、同步/异步导出，遵循当前筛选条件与 Data Scope，手机号默认脱敏导出），同时在全局组件库提供通用的上传控件与“导出任务中心”抽屉/页面（联动 SSE 完成弹窗直接触发受控下载）。

## Testing Decisions

- **测试原则**：使用真实 RustFS/S3 兼容容器（或本地基础设施）、PostgreSQL 17、Redis 7 与 BullMQ Worker 验证端到端文件流、权限隔离、大数据集流式导出内存平稳性及导入校验准确性。
- **测试接缝与覆盖模块**：
  - 单元测试（Vitest）：验证 ExcelJS 声明式列映射、字典正反向翻译、非法值行号错误报告与敏感字段默认掩码规则。
  - 后端集成测试（Hono `app.request()` + Testcontainers PostgreSQL 17 & Redis 7 & RustFS）：
    - 预签名上传拒绝非法 MIME 与超限文件大小；确认上传后可经受控接口获取短期下载 URL，跨用户或跨 **Data Scope** 下载被拒绝。
    - 小规模导出（≤ 5,000 行）直接返回可解析的 `.xlsx` 二进制流，且严格只包含操作者 **Data Scope** 内的数据行；敏感手机号为掩码。
    - 大规模导出（如 20,000 行基准测试）自动转交 BullMQ 异步生成 **Export Job**，上传 RustFS 成功后触发目标用户 SSE 通知，下载后行数与内容完整准确且进程内存平稳无泄漏。
    - 批量导入：含错误行时零脏数据入库并返回准确行号错误详情；合法数据成功入库并记录 **Audit Log**。
    - 过期导出清理处理器成功删除过期 S3 对象并将对应记录标记为已过期。

## Out of Scope

- 不包含 PDF 打印与单据渲染（`@react-pdf/renderer` / Gotenberg，按架构约束留待具体单据业务出现时再按需接入）。
- 不包含视频转码、在线图片裁剪 CDN 或公开静态图床服务。
- 不包含实时在线协同编辑表格。

## Further Notes

- 异步导出 Worker 必须使用“发起时的权限快照范围或重新校验发起人当前有效 **Data Scope**”执行查询，避免在排队期间用户权限已被收回却仍导出无权数据（推荐执行前按发起人最新 **Authorization Snapshot** 二次校验，若账号已停用或权限撤销则直接标记任务失败）。
