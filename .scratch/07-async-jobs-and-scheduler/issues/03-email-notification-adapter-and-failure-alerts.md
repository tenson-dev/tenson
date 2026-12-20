# 03: 可选降级邮件通知适配器与任务最终失败告警

**What to build:** 当任意 **Scheduled Job** 在耗尽全部重试次数并最终失败时，运维架构师可经由可切换的邮件通道（Resend 或 Nodemailer SMTP）收到单次脱敏失败告警（中间重试静默）；本地或未配置邮件凭据/收件人的环境自动降级为结构化错误日志输出，既不阻塞服务启动也不影响正常执行或日志落盘；同时沉淀领域无关的邮件通知抽象，供后续 **User** 安全通知复用。

**Blocked by:** 02: 统一 Worker 执行管线、立即执行一次与任务执行日志查询页

**Status:** resolved

- [x] 在 `apps/api` 抽象领域无关的邮件通知接口与提供方工厂，支持通过环境变量切换 `none`（默认降级）、`resend`（Resend）与 `smtp`（Nodemailer SMTP）；当选定通道缺少必要凭据或未配置告警收件人时，自动安全降级为结构化错误/告警日志输出，不抛出启动异常
- [x] 扩展 `apps/api` 环境变量 Zod 校验与根目录环境变量示例模板（包含可选的 `MAIL_PROVIDER`、`MAIL_FROM`、`RESEND_API_KEY`、`SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`JOB_ALERT_EMAIL_TO` 等配置及中文说明），确保默认本地配置零改动即可正常启动
- [x] 将邮件通知适配器接入 **Scheduled Job** Worker 的最终失败钩子：仅在 `retry_attempts` 全部耗尽、作业进入最终失败态时触发单次告警（中间重试失败保持静默）；告警内容包含任务 ID/名称/分组、`handlerKey`、`triggerType`、重试次数、失败时间、日志 ID 及经脱敏与长度截断后的错误摘要
- [x] 隔离通知投递异常：邮件服务超时、鉴权失败或网络报错时捕获并记录结构化错误日志，确保绝不影响 Worker 进程稳定性或 `sys_job_logs` 失败记录持久化
- [x] 编写单元测试（覆盖环境变量解析、Resend / SMTP / 降级日志适配器选择、告警正文敏感字段脱敏与截断、发送抛错隔离）与后端集成测试（Testcontainers PG 17 + Redis 7 与真实 BullMQ Worker）：触发配置多次重试的必败 **Scheduled Job**，验证中间重试不发最终告警、重试耗尽后精确触发一次告警，且无邮件凭据时优雅降级为结构化日志不崩溃；同步文档站（`apps/web`）中邮件通知配置与失败告警降级说明，并确保 `pnpm check`、`pnpm --filter @tenson/web build` 与受影响工作区测试全绿

**Resolution note:** 已落地领域无关邮件通知端口（`apps/api/src/lib/mail.ts`，支持 Resend / Nodemailer SMTP / 无凭据结构化日志降级与 10s 投递超时保护）、空串安全环境变量校验（`apps/api/src/env.ts` 与 `.env.example`）、重试耗尽单次告警与防主题换行注入（`apps/api/src/modules/jobs/alerts.ts`，接入 `index.ts` 与 `worker.ts`）及 `apps/web` 文档；双轴 Code Review 发现项已全部修复并通过单元与 Testcontainers 集成测试。
