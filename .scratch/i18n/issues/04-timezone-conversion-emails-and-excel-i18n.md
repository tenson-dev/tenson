# 04: 全链路时区换算、外发邮件与 Excel / Export Job 跨语种闭环

**What to build:** 按 ADR-0009 与多语种契约打通全站时间/数字/文件大小格式化、跨时区日期区间筛选、三语外发邮件与跨语种 Excel 导入导出：**User** 在任意 **Locale** 与 **Time Zone** 下查看时间戳、按自然日筛选日志与用户、接收密码重置邮件或导入/导出 Excel（含异步 **Export Job**），均能得到语言一致且无跨天偏差的结果，同时 **Scheduled Job** 继续稳定以 `UTC` 基准调度执行。

**Blocked by:** 01: i18n 基础契约、偏好双层存储与热切换主干; 02: API 错误契约、静态 Zod 校验与 Better Auth/中间件本地化; 03: Medusa 风格多态 `sys_translations` 与字典多语言端到端闭环

**Status:** ready-for-agent

- [ ] `apps/admin` 基于当前激活的 `(locale, timezone)` 与 `@date-fns/tz`（`TZDate`）及 `date-fns/locale`（`zhCN` / `enUS` / `ja`）重构时间格式化与自然日边界换算工具：全站日期范围筛选（**Audit Log**、**Login Log**、**Job Log**、**User** 等）严格按当前有效 **Time Zone** 计算夏令时安全的 `startOfDay` / `endOfDay` 并转为 UTC ISO 区间提交后端；同步统一时长、TTL、导出倒计时、数字与文件大小格式化，彻底清除所有裸 `.toLocaleString()` 与硬编码 `zhCN` / `"zh-CN"`。
- [ ] 外发邮件三语化：密码重置邮件使用触发请求的有效 `(locale, timezone)` 渲染 `zh-CN` / `en-US` / `ja-JP` 主题与正文；**Scheduled Job** 最终失败告警邮件按部署环境变量 `APP_DEFAULT_LOCALE`（默认 `zh-CN`）与 `APP_DEFAULT_TIMEZONE`（默认 `Asia/Shanghai`）渲染三语通知，避免后台无请求告警依赖外部请求上下文。
- [ ] Excel 导出引擎与 **Export Job** 升级：移除硬编码的 `Asia/Shanghai` 与中文布尔/表头/连接符；同步导出采用请求有效 `(locale, timezone)`，异步 **Export Job** 在入队任务载荷中固化触发时的 `(locale, timezone)`，按目标语种输出文件名、Sheet 名、表头、布尔值（`是/否`、`Yes/No`、`はい/いいえ`）、角色连接符与字典标签，并按目标 **Time Zone** 格式化日期时间单元格与文件名时间戳。
- [ ] Excel 导入引擎与用户导入升级：按当前请求 **Locale** 生成三语导入模板与填写说明页；导入解析器自动兼容 `zh-CN` / `en-US` / `ja-JP` 全部受支持语种表头（含各语种必填标记归一化及原始字段名）以及全部语种的 **Dictionary Item** 标签或原始 `value`；导入错误明细报告与失败原因按触发请求 **Locale** 输出。
- [ ] **Scheduled Job** Cron 解析与 BullMQ 调度维持 `UTC` 执行基准不变，前端任务列表、Cron 预览（未来 5 次触发时间）与 **Job Log** 时间列按用户当前 **Time Zone** 渲染并明示 `UTC` 调度基准。
- [ ] 补齐 `@date-fns/tz` 跨时区与夏令时边界单测，以及覆盖三语密码重置与告警邮件、同步/异步 **Export Job** `(locale, timezone)` 快照输出、以及中/英/日跨语种 Excel 模板导入解析与错误报告的真实后端集成测试，确保 `pnpm check` 与受影响测试全绿。
