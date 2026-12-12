# 01: 用户导入与三语模板

**What to build:** 管理员从用户管理下载带说明的模板，调序或混用三语列名后一次新增一批 **User**。只要一行不合规，整批都不写入。二次开发者可复用这套弹窗和导入流程，用户专属的身份、密码和分配规则留在业务模块。（用户故事 1、2、3、6、7、8、9、12、14、15）

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 用户模块通过 `ImportDefinition` 声明列、必填条件、文本格式、宽度、三语说明、示例、敏感值处理和业务方法。通用流程负责解析、预检、汇总、提交与反馈。模块可单独启用导入，共享契约承载限制、策略、权限和结果，Admin 复用通用弹窗与专用文件传输。
- [x] 下载模板和提交都要求导入 **Permission**，缺少权限返回 403。用户管理只说明新增规则。multipart 的 `file` 只收一个 .xlsx，省略 `conflictPolicy` 等同 `error`。直接提交 `skip`、`update` 或未知策略返回 400 和 `VALIDATION_ERROR`。
- [x] 弹窗直接向业务导入接口提交文件，不申请普通附件上传地址、不经过附件确认或绑定。模板下载复用现有浏览器下载能力，上传和模板下载都携带身份与地区偏好。
- [x] 读回三语模板。首张表只有表头，用户名、姓名、邮箱、初始密码和部门必填，手机号、角色编码和状态可选。第二张表说明规则、示例和可用关联值，遵守当前 **Permission** 和 **Data Scope**。模板与校验随同一初始密码最小长度 **System Setting** 变化。
- [x] 弹窗提示格式、大小和行数限制。按注册的完整路径与 POST 方法，在全局 2 MiB 限制前识别导入。先查 11 MiB 总包，再查 10 MiB 单文件。边界值可解析，多 1 字节均返回 413 和 `VALIDATION_ERROR`，分别使用 `errors.importBodyTooLarge`、`validation.xlsxSizeLimit`。用超过 2 MiB 的有效文件验证导入可达，未注册的普通请求超过 2 MiB 仍被拒绝。
- [x] 沿用扩展名、MIME、结构、解压后 50 MiB、500 个归档条目、单格 2,000 字符及全表 1,000 万字符限制，包括辅助列。导入不自动附加普通写请求的幂等键。
- [x] 首表第 1 行按 NFKC 规范化，去掉首尾空白和星号、末尾的「（必填）」「（必須）」「(Required)」并再次去除两端空白。忽略大小写，按字段标识和三语列名匹配。调序、全角和混用均可识别。「用户名」与「Username」并存报 `errors.excelHeadersDuplicate`，缺必要表头报 `errors.excelHeadersMissing`。
- [x] 未知列、空表头和仅导出列不参与取值、校验、写入或报告。仅当已识别导入列中有去除首尾空白后非空的值才计数据行，0 和“否”有效。仅有表头、样式、空白或辅助值报 `errors.excelNoData`。空隙不改变错误的 Excel 原始行号。
- [x] 两种读取路径都在排除空行前检查实际行号。第 2 至 10,001 行允许留空隙，第 10,002 行起有实际记录即使只有样式也报 `errors.excelRowPositionExceeded`。5,000 个非空行进入预检，第 5,001 个报 `errors.excelRowsExceeded`。上述表头和行数错误均返回 400 和 `VALIDATION_ERROR`。
- [x] 批量加载 **Dictionary** 和关联数据。先匹配有效编码，再匹配三语标签。同一 **Dictionary Item** 的英日标签同为 VIP 可命中，多个有效项同名或无匹配报行错。状态缺省为启用。**Department** 按编号或唯一名称检查可用性及分配范围，**Role** 按编码检查分配权。
- [x] 用户名和邮箱分别规范化，检查文件内和库中重复。100 行中有一行重复、密码过短、部门不可用或角色越权时，返回 422 和 `IMPORT_VALIDATION_FAILED`。回读确认新增 **User** 和角色绑定均为 0。
- [x] 复用单条创建规则。事务外准备密码摘要和手机号加密，事务内复核部门、角色与范围，分批写入并一次提交。提交前部门停用返回 400，并发新增唯一冲突返回 409、`CONFLICT` 和 `errors.importConflict`，均整批回滚。
- [x] 成功后记录 **Audit Log** 并失效受影响的 **Authorization Snapshot**。核对登录、手机号加密和角色绑定。弹窗显示 `createdCount`、`updatedCount`、`skippedCount`。`importedCount` 等于新增加更新，`totalRows` 等于实际导入加跳过。刷新失败不改变成功结果。
- [x] 对照静态 OpenAPI、在线 `/doc` 和生成客户端，检查 `GET /api/users/import/template` 的二进制响应、`POST /api/users/import` 的 `multipart/form-data` 字段与 200、422 结果结构，以及 400、403、409、413 错误声明。保留原生流式传输能力。
- [x] 浏览器点击下载模板，捕获 `download` 事件，校验文件名和两张表。用真实 HTTP 上传并回读业务数据，核对 zh-CN、en-US、ja-JP 的模板、弹窗、计数、错误和 ICU 参数。

## Comments

[用户导入集成测试](../../../apps/api/tests/integration/users/import.test.ts) 和 [Excel 单元测试](../../../apps/api/tests/unit/excel) 覆盖表头、行号、请求与文件边界、整批回滚和并发冲突。[浏览器测试](../../../e2e/user-import.spec.ts) 在三种语言下下载并解析模板的两张工作表，提交后回读新增记录，再次提交得到 422。
