# 03: 可选降级邮件通知适配器与任务最终失败告警

**What to build:** 为平台交付统一、可扩展且支持无凭据优雅降级的邮件通知适配器（通过环境变量在 Resend、Nodemailer SMTP 与结构化日志降级之间切换，方便后续账号/安全通知复用），并将其接入 **Scheduled Job** Worker 的最终失败生命周期：仅当作业重试次数全部耗尽并最终失败时发送脱敏告警，本地未配置邮件凭据或收件人时自动降级为结构化错误日志，绝不阻塞服务启动或导致 Worker 崩溃。

**Blocked by:** 02: 统一 Worker 执行管线、立即执行一次与任务执行日志查询页

**Status:** ready-for-agent

- [ ] 在 `apps/api` 抽象领域无关的邮件通知接口与提供方工厂，支持通过环境变量切换 `none`（默认降级）、`resend`（Resend）与 `smtp`（Nodemailer SMTP）；当选定通道缺少必要凭据或未配置告警收件人时，自动安全降级为结构化错误/告警日志输出，不抛出启动异常
- [ ] 扩展 `apps/api` 环境变量 Zod 校验与根目录 `.env.example`（包含可选的 `MAIL_PROVIDER`、`MAIL_FROM`、`RESEND_API_KEY`、`SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`JOB_ALERT_EMAIL_TO` 等配置及中文说明），确保默认本地配置零改动即可正常启动
- [ ] 将邮件通知适配器接入 **Scheduled Job** Worker 的最终失败钩子：仅在 `retry_attempts` 全部耗尽、作业进入最终失败态时触发单次告警（中间重试失败保持静默）；告警内容包含任务 ID/名称/分组、`handlerKey`、`triggerType`、重试次数、失败时间、日志 ID 及经脱敏与长度截断后的错误摘要
- [ ] 隔离通知投递异常：邮件服务超时、鉴权失败或网络报错时捕获并记录结构化错误日志，确保绝不影响 Worker 进程稳定性或 `sys_job_logs` 失败记录持久化
- [ ] 编写单元测试（覆盖环境变量解析、Resend / SMTP / 降级日志适配器选择、告警正文敏感字段脱敏与截断、发送抛错隔离）与后端集成测试（Testcontainers PG 17 + Redis 7 与真实 BullMQ Worker）：触发配置多次重试的必败 **Scheduled Job**，验证中间重试不发最终告警、重试耗尽后精确触发一次告警，且无邮件凭据时优雅降级为结构化日志不崩溃；确保 `pnpm check` 与受影响工作区测试全绿
