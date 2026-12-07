# 04: 用户管理 Excel 模板下载与流式批量导入（Zod 校验与错误报告）

**What to build:** 后台 **User** 能够在「用户管理」页面一键下载标准 Excel 导入模板，按表头与字典说明填写后通过拖拽上传批量导入 **User**；服务端流式解析 `.xlsx`（防 Zip Bomb 与超限行攻击），逐行执行 Zod v4 校验、**Dictionary** 中文标签反向翻译以及 **Department** 归属 **Data Scope** / 防越权授角检查。若存在任意错误行则零脏数据写入，并返回精确到行号、字段与原因的错误清单及可下载的错误明细 `.xlsx` 报告；全部通过后分批事务落库、刷新相关缓存并写入 **Audit Log**。

**Blocked by:** 01: 对象存储基础设施、预签名直传与受控下载闭环, 02: 流式 Excel 引擎与用户管理同步导出（≤ 5,000 行）

**Status:** resolved

- [x] 在 `@workspace/shared` 的 **Permission** 目录新增 `system:user:import`（挂在「用户管理」菜单下）并确保幂等种子可同步写入
- [x] 在 `apps/api` 新增标准 **User** 导入模板下载接口（原生 Hono 二进制路由，受 `system:user:import` 守卫）：基于工单 02 的声明式列定义生成带规范表头、示例行、字段填写说明及当前有效 **Dictionary** 可选值提示的 `.xlsx` 模板
- [x] 在 `apps/api` 新增流式 Excel 批量导入接口（原生 Hono multipart 上传路由，经 `runtime.protect()` 施加 `system:user:import` **Permission**、限流与 **Audit Log**）：
  - 严格限制上传文件体积、MIME/后缀与最大解析行数，使用 ExcelJS `WorkbookReader` 流式逐行读取防止 Zip Bomb 与内存膨胀
  - 逐行结合 Zod v4 Schema、**Dictionary** 反向翻译（中文标签 → 系统编码）、文件内与数据库查重（用户名、邮箱）以及安全守卫（目标 **Department** 必须在操作者 **Data Scope** 内；所授 **Role** 遵守防越权边界，非 **Super Admin** 禁止授予 **Super Admin** 或超出自身权限集的 **Role**）
  - **原子性校验与错误报告**：发现任意行错误时零数据入库，返回结构化错误摘要与行级明细（行号、字段名、错误原因），并生成附带「错误原因」列的 `.xlsx` 失败行报告存入私有对象存储（短期过期，经工单 01 `sys_files` 受控下载，仅发起人可下载）
  - **事务落库**：全部行校验通过后在事务内分批创建 **User**、凭据密码哈希（Better Auth 兼容）、加密手机号与盲索引及 **Role** 绑定，完成后触发相关缓存失效并记录 **Audit Log**（不记录明文密码与未脱敏手机号）
- [x] 在 `apps/admin`「用户管理」页面新增「导入用户」入口与弹窗（使用 `<Can permission="system:user:import">` 与 `<FormDialog>` / `@workspace/ui` `FileInputDropzone`）：支持一键下载导入模板、拖拽选择 `.xlsx` 提交导入、表格化展示行号/字段/原因错误明细与下载错误报告 `.xlsx`，导入成功后提示导入总数并刷新用户列表
- [x] 编写单元测试（**Dictionary** 反向翻译、Zod 逐行校验、重复键检测、Zip Bomb / 行数超限拦截）与后端集成测试（Testcontainers PostgreSQL 17 + Redis 7 + RustFS）：验证模板可正常下载解析；验证含重复用户名、非法手机号、未知 **Department**、越权 **Data Scope** / **Role** 或非法字典标签时零脏数据入库、返回精确行号错误并可下载包含错误列的 `.xlsx` 报告；验证合法表格导入后用户数据、密文手机号与登录凭据正确落库并写入 **Audit Log**；确保 `pnpm check`、`pnpm openapi:check` 与受影响工作区测试通过

**Resolution:** Added `system:user:import` permission, ZIP Central Directory pre-decompression Zip Bomb guard + ExcelJS streaming reader/template/error-report engine (`apps/api/src/modules/excel/import.ts`), atomic User import service & routes (`GET /api/users/import/template`, `POST /api/users/import`, `GET /api/users/import/error-reports/{fileId}/download-url`), Better Auth scrypt password hashing (`@workspace/auth/server`), Admin `UserImportDialog` with `FileInputDropzone` & error-report download, and verified unit + PostgreSQL 17 / Redis 7 / RustFS integration tests.
