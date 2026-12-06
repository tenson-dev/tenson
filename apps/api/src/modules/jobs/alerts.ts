import { redactSensitiveText } from "@workspace/shared";

import type { ApiEnv } from "../../env";
import {
  createMailNotificationAdapterFromEnv,
  type MailNotificationAdapter,
  parseEmailRecipients,
  type StructuredNotificationLogEntry,
  type StructuredNotificationLogger,
} from "../../lib/mail";
import type { JobFinalFailureCallback, JobFinalFailureEvent } from "./worker";

const MAX_ALERT_ERROR_SUMMARY_CHARS = 800;
const MAX_ALERT_STACK_EXCERPT_CHARS = 1_500;

function sanitizeSubjectFragment(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim();
}

function truncateAlertText(raw: string, maxChars: number): string {
  const sanitized = redactSensitiveText(raw);
  if (sanitized.length <= maxChars) {
    return sanitized;
  }
  return `${sanitized.slice(0, maxChars)}\n... (已截断，完整堆栈请查看任务日志)`;
}

export interface FormattedJobFailureAlert {
  readonly subject: string;
  readonly text: string;
  readonly errorSummary: string;
}

export function formatJobFailureAlert(event: JobFinalFailureEvent): FormattedJobFailureAlert {
  const safeJobName = sanitizeSubjectFragment(event.jobName);
  const errorSummary = truncateAlertText(event.errorMessage, MAX_ALERT_ERROR_SUMMARY_CHARS);
  const safeStackExcerpt = truncateAlertText(event.errorStack, MAX_ALERT_STACK_EXCERPT_CHARS);

  const subject = `[Scheduled Job 最终失败告警] ${safeJobName} (#${event.jobId})`;
  const text = [
    "定时任务在耗尽全部重试次数后最终失败，请及时排查：",
    "",
    `- 任务标识：#${event.jobId}（${safeJobName} / 分组：${event.jobGroup}）`,
    `- 处理器：${event.handlerKey}`,
    `- 触发方式：${event.triggerType}`,
    `- 重试进度：${event.attemptsMade}/${event.maxAttempts}`,
    `- 失败时间：${event.failedAt}`,
    `- 日志编号：${event.logId !== null ? `#${event.logId}` : "无"}`,
    "",
    "错误摘要（已脱敏）：",
    errorSummary,
    "",
    "堆栈节选（已脱敏）：",
    safeStackExcerpt,
  ].join("\n");

  return { subject, text, errorSummary };
}

function defaultAlertLogger(entry: StructuredNotificationLogEntry): void {
  console.error("[jobs:alert]", JSON.stringify(entry));
}

export function createJobFailureAlertHandler(deps: {
  readonly mailer: MailNotificationAdapter;
  readonly recipients: readonly string[];
  readonly logger?: StructuredNotificationLogger;
}): JobFinalFailureCallback {
  const { mailer, recipients } = deps;
  const logger = deps.logger ?? defaultAlertLogger;

  return async (event: JobFinalFailureEvent): Promise<void> => {
    const formatted = formatJobFailureAlert(event);

    if (recipients.length === 0) {
      logger({
        level: "error",
        event: "scheduled_job.final_failure.degraded_log",
        reason: "未配置 JOB_ALERT_EMAIL_TO 收件人，已自动降级为结构化告警日志",
        jobId: event.jobId,
        jobName: event.jobName,
        jobGroup: event.jobGroup,
        handlerKey: event.handlerKey,
        triggerType: event.triggerType,
        logId: event.logId,
        attemptsMade: event.attemptsMade,
        maxAttempts: event.maxAttempts,
        failedAt: event.failedAt,
        subject: formatted.subject,
        errorSummary: formatted.errorSummary,
      });
      return;
    }

    try {
      await mailer.sendMail({
        to: recipients,
        subject: formatted.subject,
        text: formatted.text,
      });
    } catch (error) {
      logger({
        level: "error",
        event: "scheduled_job.final_failure.alert_error",
        jobId: event.jobId,
        logId: event.logId,
        error: redactSensitiveText(error instanceof Error ? error.message : String(error)),
      });
    }
  };
}

export function createJobFailureAlertHandlerFromEnv(
  env: Pick<
    ApiEnv,
    | "MAIL_PROVIDER"
    | "MAIL_FROM"
    | "RESEND_API_KEY"
    | "SMTP_HOST"
    | "SMTP_PORT"
    | "SMTP_SECURE"
    | "SMTP_USER"
    | "SMTP_PASS"
    | "JOB_ALERT_EMAIL_TO"
  >,
): JobFinalFailureCallback {
  const mailer = createMailNotificationAdapterFromEnv(env);
  const recipients = parseEmailRecipients(env.JOB_ALERT_EMAIL_TO);
  return createJobFailureAlertHandler({ mailer, recipients });
}
