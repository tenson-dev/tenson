# 09: 文件管理与附件示例支持新旧版 Office 文档

**Blocked by:** 无

**Status:** resolved

**What to build:** 延续[文件与附件管理](../spec.md)的上传、筛选、复用与授权下载流程，让 User 可以提交旧版和新版 Office 原件。

- [x] 文件管理和补充材料接受 DOC、DOCX、XLS、XLSX、PPT、PPTX。正文只接受 PDF、DOC、DOCX、TXT。
- [x] 共用 MIME 与后缀配对校验，拒绝错配。保持原体积、数量、权限与其他字段限制。
- [x] 按类型筛选、选择已有文件、保存后重新读取并下载原件。PPT 和 PPTX 使用已有 Hugeicons 两种样式。
- [x] 同步中英日指南及生成客户端。预览、Excel 数据导入和依赖保持不变。

## Comments

### 2026-12-13 云端验证

以 `origin/develop` 的 `f514f68` 为基线。

- 修改前运行共享包 `tests/files.test.ts` 和 UI `tests/blocks/file-type-icon.test.tsx`，DOC、PPT、PPTX 上传校验 3 项失败，PPT、PPTX 图标 2 项失败。实现后共享包 69 项、UI 93 项全部通过，覆盖六种格式、大小写、错配、通用 MIME 拒绝、字段范围和预览边界。
- 真实 PostgreSQL、Redis、RustFS 首次准备超过 60 秒。用 `pnpm --filter @tenson/api test:integration tests/integration/attachments/selection.test.ts -t 'filters Office' --testTimeout=300000 --hookTimeout=300000` 重跑通过。用可区分的测试字节直传独立 DOC、PPT 和本地 PPTX，核对类型筛选、候选范围、保存顺序、正文拒绝 PPT 后的回显和三份授权下载内容。
- `pnpm openapi:check` 和 `pnpm i18n:check` 通过。生成客户端只更新文件列表及候选查询的类型枚举。

### 2026-12-13 本地验收

- 在 Chromium 中选用同一批六份真实 Office 文件，后端使用隔离的 PostgreSQL、Redis 和私有 RustFS。[修改前](../evidence/office-before.png)只有 DOCX、XLS、XLSX 进入队列。[修改后](../evidence/office-uploaded.png)六份原件均已上传，按扩展名分别查询并下载，文件内容与原件逐字节一致。
- 用本地 DOC 作正文，从文件管理选择 PPTX，再添加本地 PPT。[保存并刷新](../evidence/office-saved.png)后正文、补充材料与顺序均正确。
- PPTX 后缀搭配 PPT 的 MIME 时，预签名接口返回 400。复核发现头像用途也接受了新增格式，现已按上传用途区分。头像选择框、上传前校验和预签名接口均有回归测试。
- 本地使用仓库默认超时，`pnpm openapi:check`、`pnpm check`、`pnpm test --concurrency=1 --continue` 均通过，共 996 项测试。Admin 和 Web 生产构建成功，`pnpm test:build --concurrency=1` 的 7 项构建验证全部通过。
