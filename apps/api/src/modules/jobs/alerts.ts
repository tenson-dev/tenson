import { redactSensitiveText } from "@workspace/shared";

import type { WorkerEnv } from "../../env";
import { truncateText } from "../../lib/async-utils";
import {
  createMailNotificationAdapterFromEnv,
  type MailNotificationAdapter,
  parseEmailRecipients,
} from "../../lib/mail";
import type { JobFinalFailureCallback, JobFinalFailureEvent } from "./worker";

const MAX_ALERT_ERROR_SUMMARY_CHARS = 800;
const MAX_ALERT_STACK_EXCERPT_CHARS = 1_500;
const ALERT_TRUNCATE_SUFFIX = () => "\n... (已截断，完整堆栈请查看任务日志)";

function sanitizeSubjectFragment(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim();
}

export interface FormattedJobFailureAlert {
  readonly subject: string;
  readonly text: string;
  readonly errorSummary: string;
}

export function formatJobFailureAlert(event: JobFinalFailureEvent): FormattedJobFailureAlert {
  const safeJobName = sanitizeSubjectFragment(event.jobName);
  const errorSummary = truncateText(
    redactSensitiveText(event.errorMessage),
    MAX_ALERT_ERROR_SUMMARY_CHARS,
    ALERT_TRUNCATE_SUFFIX,
  ).text;
  const safeStackExcerpt = truncateText(
    redactSensitiveText(event.errorStack),
    MAX_ALERT_STACK_EXCERPT_CHARS,
    ALERT_TRUNCATE_SUFFIX,
  ).text;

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

/**
 * Formats an exhausted Scheduled Job failure event and delegates delivery, empty-recipient
 * degradation, timeout enforcement, and exception isolation to the single `MailNotificationAdapter` seam.
 */
export function createJobFailureAlertHandler(deps: {
  readonly mailer: MailNotificationAdapter;
  readonly recipients: readonly string[];
}): JobFinalFailureCallback {
  const { mailer, recipients } = deps;

  return async (event: JobFinalFailureEvent): Promise<void> => {
    const formatted = formatJobFailureAlert(event);
    await mailer.sendMail({
      to: recipients,
      subject: formatted.subject,
      text: formatted.text,
      context: {
        jobId: event.jobId,
        jobName: event.jobName,
        jobGroup: event.jobGroup,
        handlerKey: event.handlerKey,
        triggerType: event.triggerType,
        logId: event.logId,
        attemptsMade: event.attemptsMade,
        maxAttempts: event.maxAttempts,
        failedAt: event.failedAt,
        errorSummary: formatted.errorSummary,
      },
    });
  };
}

export function createJobFailureAlertHandlerFromEnv(
  env: Pick<
    WorkerEnv,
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
