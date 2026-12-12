# 07: 历史导出文件授权

**What to build:** 导出人从导出中心或完成通知申请历史文件时，系统统一核对当前导出权限。仅调岗缩小范围仍可下载原文件，失去导出权限后无法再申请新链接。可直接用现有已完成的 **Export Job** 验收。（用户故事 22、23、25）

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 导出中心 `GET /api/exports/{id}/download-url` 和完成通知 `GET /api/exports/{id}/download` 共用授权判断。核对本人、任务业务类型对应的当前导出 **Permission**、任务完成、关联文件为 `export_artifact` 且已就绪、任务和文件均未过期。授权失败时不返回短期链接或对象存储跳转。
- [x] 具备模块导出权限的本人无需文件管理权限即可从业务入口下载。即使再授予 `system:file:download`，`GET /api/files/{id}/download-url` 仍拒绝签发导出文件链接。更新原先断言该请求返回 200 的测试。导出文件不进入普通附件列表、详情或 `sys_attachments`。
- [x] 普通附件回归覆盖已关联、未绑定暂存及历史永久文件。已关联附件的业务和通用入口均要求文件下载权限、记录读取权限及 **Data Scope**。有效暂存附件仍限有下载权限的上传者，历史永久附件与头像沿用原规则。
- [x] 生成文件后仅缩小 **Data Scope**，仍可下载原文件，无需重新逐行授权。导出中心返回短期地址，通知入口返回 302 和 `Cache-Control: no-store`。分别点击两处下载，捕获浏览器 `download` 事件并比对文件内容。撤销导出权限后两个入口都停止签发，已发出的短期链接仍可能在到期前有效。
- [x] **Export Job** 和文件归请求生效的 **User**（`authz.userId`）。在 **Impersonation** 中发起并退出后，目标用户可按自身权限下载，原管理员不因模拟关系获得所有权。文件沿用发起时操作者的 **Locale** 和 **Time Zone**，**Audit Log** 以 `impersonatedBy` 区分两人且不含预签名链接。
- [x] 准备没有新行列参数、仍有效的已完成旧任务。列表保留原发起人、业务类型、完成状态、行数、原文件及到期时间。两种入口均按当前权限签发，不要求补齐行列参数或重新生成。切换本身不读写对象存储。
- [x] 沿用导出留存 **System Setting**（默认 7 天）和原清理窗口。任务或文件一到期就拒绝签发，即使对象尚未删除。用真实任务列表和下载请求核对未完成、未就绪、非本人和已过期场景。
- [x] 用 `cleanup-expired-exports` 验证同批对象删除成功、对象已不存在和删除失败三种结果。只有确认删除或不存在的文件才记为 `cleaned`，有关联文件的任务随后记为 `expired`。失败或跳过项不提前标记，下次清理只重试仍符合条件的对象。核对任务日志、数据库和 RustFS，仍被引用的普通附件保持可用。

## Comments

[历史下载](../../../apps/api/tests/integration/exports/downloads.test.ts) 和 [清理测试](../../../apps/api/tests/integration/exports/cleanup.test.ts) 覆盖撤权、范围变化、模拟登录、过期和部分回收失败。[浏览器测试](../../../e2e/users/access-and-sessions.spec.ts) 比对通知和导出中心两次下载的文件。隔离库升级前后，已完成文件的 SHA-256 相同。[普通附件](../../../e2e/file-attachments.spec.ts) 与 [私有桶上传](../../../e2e/rustfs-upload.spec.ts) 回归通过。
