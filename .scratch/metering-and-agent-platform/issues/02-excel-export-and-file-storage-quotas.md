# 02: Excel 导出与 File 存储配额联动接入

**What to build:** 将后台既有的 Excel 数据导出与 **File** 对象存储生命周期接入统一计量与硬配额守卫：当 **User** 触发同步导出或异步 **Export Job** 时按 `export.rows` 校验并计入行配额；当 **User** 确认上传 **File** 时按 `storage.bytes` 校验并扣减所属 **Department** 存储额度，待清理任务将失效或已删 **File** 从 `pending_cleanup` 推进至 `cleaned` 后自动回收对应额度，并在界面与用量大盘中准确反馈。

**Blocked by:** 01: 统一计量与实时配额底座（配额策略管理 + API Key 首批接入）

**Status:** resolved

- [x] 同步 Excel 导出与异步 **Export Job** 派发前均校验 `export.rows` 配额，超限时拒绝并返回标准 `429`/`402` 错误码，导出完成后按实际导出行数异步入账且幂等防重
- [x] **File** 上传确认流程校验并扣减所属 **Department** 的 `storage.bytes` 配额，防止超额占用对象存储空间
- [x] 对象存储清理任务成功移除底层对象并将 **File** 标记为 `cleaned` 后，同步触发 `storage.bytes` 配额回收与负向/回收流水记账，清理失败时不误释放或误扣减
- [x] 管理端导出与文件上传交互对配额超限错误给出三语可读提示（同步维护 `zh-CN`、`en-US`、`ja-JP`），用量大盘可按 `export.rows` 与 `storage.bytes` 指标查看 **Department** 消耗趋势
- [x] 补齐真实 PostgreSQL、Redis 与 RustFS 测试用例，覆盖同步导出超限、异步 **Export Job** 计量、文件上传超限、清理回收释放额度以及全仓 `pnpm check` 门禁通过

## Comments

- **Merged**: `7e60ec3d`（及复审修复合并 `260b4ea3`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards & Spec）全部通过。
- **Verification**: 真实 PostgreSQL + Redis + RustFS 集成测试、`apps/admin` 391 tests、`pnpm check`、`pnpm openapi:check` 全部通过。
