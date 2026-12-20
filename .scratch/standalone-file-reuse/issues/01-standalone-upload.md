# 01: 独立上传与下载

**What to build:** 文件管理员直接从文件管理页上传多份独立文件，核对上传结果，刷新后按权限查找并下载长期保留的原件。（用户故事 1–3、6、17）

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 管理页操作区提供多文件点选、拖放、逐项进度和单项重试，成功项不会重复上传。关闭后已确认文件仍可查找，保留原有查询和视图。
- [x] 在私有存储直传和确认流程中以用途明确区分独立文件。管理页上传须有列表和上传权限，服务端检查归属、格式、大小与确认结果。未确认文件到期清理，确认后即使未关联也长期保留，重复确认不改变结果。
- [x] 独立文件在文件数据范围内可见，未引用时显示未关联。提供受控下载及详情，下载需要下载权限。列表契约提供稳定的来源和状态。保留现有业务附件、历史永久文件及专用文件的权限和回收行为。
- [x] 同步共享契约、OpenAPI、三语与审计。验证真实存储的上传确认、跨部门可见性、下载字节、未确认到期与确认后超过 24 小时的留存，并覆盖部分失败后重试。

## Comments

2026-12-13 在独立工作树完成验证。

- 列表和详情返回 `bizType`、`expiresAt`、`associationStatus` 和 `canDownload`。独立文件使用 `standalone`，确认后清空到期时间。业务附件保留 `general_attachment` 的暂存和授权规则。关联状态按全部引用判断，业务摘要和计数仅使用可读记录。
- 在隔离的 PostgreSQL、Redis、RustFS 测试容器执行 `pnpm --filter @tenson/api test:integration tests/integration/attachments.test.ts tests/integration/storage.test.ts --maxWorkers=1`，27 项通过。将清理时钟推进 25 小时后，未确认文件已回收，已确认文件仍可下载原始内容。覆盖授权变更、跨部门范围、同名文件分页、格式与字节数校验以及审计。
- Chromium 在隔离环境中拖入 PDF 和 CSV，打断 CSV 直传后仅重试该项，保留搜索词，下载字节与原件一致。模拟确认响应丢失，实测 1 次申请、1 次 PUT、同一文件 ID 的 2 次确认，列表仅新增 1 行。撤回权限后原会话的下一次请求被拒绝，刷新页面后按钮同步更新。390 像素窄屏三语各选择 12 份长文件名，队列可滚动，按 Escape 关闭后焦点回到上传入口。
- `pnpm --filter @tenson/admin test tests/components/system/files.test.tsx tests/components/attachments tests/lib/file-transfer.test.ts tests/components/controlled-file-uploader.test.tsx --maxWorkers=1` 通过 66 项。`pnpm --filter @tenson/shared test --maxWorkers=1` 通过 60 项。`pnpm openapi:sync`、`pnpm openapi:check` 和 `pnpm check` 均通过。
