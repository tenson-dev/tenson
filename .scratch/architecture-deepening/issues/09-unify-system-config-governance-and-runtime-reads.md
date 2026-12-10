# 09: 统一 System Config 写入校验与强类型运行期读取

**What to build:** 以单一声明式内置 **System Config** 规格表同时驱动配置写入校验与运行期强类型整数读取，修复 **Export Job** 保留天数（`sys.export.retentionDays`）允许写入非法字符串与运行期宽松整数解析的缺陷，合并重复的 Redis 缓存与查表实现，并补齐清理任务的超时中止摘要与三语 **Job Log** 输出。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 在 **System Config** 模块建立单一内置配置规格表（覆盖全部日志保留天数键与 `sys.export.retentionDays`），由配置管理写入接口校验与运行期读取共同消费，对 `sys.export.retentionDays` 的非整数或超出 `1..365` 范围的写入请求直接返回 `400` 校验错误
- [ ] 合并配置管理与运行期读取各自重复构造的数据库查询与 Redis JSON 缓存，运行期整数解析统一采用严格十进制校验（拒绝 `"30days"` 等尾随非法字符并在非法时按规格安全回退或报无效）
- [ ] 删除零调用方的过期导出保留天数解析死代码，让 **Export Job** 生产与清理任务直接消费统一的强类型保留天数读取接口，不再在调用方重复声明键名与上下界
- [ ] 为 **Export Job** 过期清理补齐 `AbortSignal` 中止响应与超时进度摘要注册，并将 **Export Job** 清理与 **Log** 清理的 **Job Log** 摘要全面接入三语服务端词条（`zh-CN`、`en-US`、`ja-JP` 键集合与占位符一致）
- [ ] 删除配置与导出单元测试中模拟 Drizzle 链式查询的脆弱 Mock，改由真实数据库/Redis 集成测试验证 `sys.export.retentionDays` 写入拒绝、严格整数解析与清理摘要本地化；全仓 `pnpm check`（含 `pnpm i18n:check`）与受影响集成测试全绿
