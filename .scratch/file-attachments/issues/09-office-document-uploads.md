# 09: 文件管理与附件示例支持新旧版 Office 文档

**Status:** ready-for-agent

**What to build:** 延续[文件与附件管理](../spec.md)的上传、筛选、复用与授权下载流程，让 User 可以提交旧版和新版 Office 原件。

- [ ] 文件管理和补充材料接受 DOC、DOCX、XLS、XLSX、PPT、PPTX。正文只接受 PDF、DOC、DOCX、TXT。
- [ ] 共用 MIME 与后缀配对校验，拒绝错配。保持原体积、数量、权限与其他字段限制。
- [ ] 按类型筛选、选择已有文件、保存后重新读取并下载原件。PPT 和 PPTX 使用已有 Hugeicons 两种样式。
- [ ] 同步中英日指南及生成客户端。预览、Excel 数据导入和依赖保持不变。

## Comments

2026-12-13 基于 `origin/develop` 的 `f514f68` 验证。

- 修改前运行共享包 `tests/files.test.ts` 和 UI `tests/blocks/file-type-icon.test.tsx`，DOC、PPT、PPTX 上传校验 3 项失败，PPT、PPTX 图标 2 项失败。实现后共享包 69 项、UI 93 项全部通过，覆盖六种格式、大小写、错配、通用 MIME 拒绝、字段范围和预览边界。
- 真实 PostgreSQL、Redis、RustFS 首次准备超过 60 秒。用 `pnpm --filter api test:integration tests/integration/attachments/selection.test.ts -t 'filters Office' --testTimeout=300000 --hookTimeout=300000` 重跑通过。用可区分的测试字节直传独立 DOC、PPT 和本地 PPTX，核对类型筛选、候选范围、保存顺序、正文拒绝 PPT 后的回显和三份授权下载内容。
- `pnpm openapi:check` 和 `pnpm i18n:check` 通过。生成客户端只更新文件列表及候选查询的类型枚举。
