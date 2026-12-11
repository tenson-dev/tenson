import { JOB_TRIGGER_TYPES, redactSensitiveText } from "@workspace/shared";
import { DEFAULT_REGIONAL_PREFERENCES, type RegionalPreferences } from "@workspace/shared/i18n";

import type { MailAlertEnv } from "../../env";
import { truncateText } from "../../lib/async-utils";
import {
  createApiFormatter,
  createApiTranslator,
  getSystemRegionalPreferences,
} from "../../lib/i18n";
import {
  createMailNotificationAdapterFromEnv,
  type MailNotificationAdapter,
  parseEmailRecipients,
} from "../../lib/mail";
import type { SettingsReader } from "../settings/reader";
import type { JobFinalFailureCallback, JobFinalFailureEvent } from "./worker";

const MAX_ALERT_ERROR_SUMMARY_CHARS = 800;
const MAX_ALERT_STACK_EXCERPT_CHARS = 1_500;

function sanitizeSubjectFragment(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim();
}

export interface FormattedJobFailureAlert {
  readonly subject: string;
  readonly text: string;
  readonly errorSummary: string;
}

export function formatJobFailureAlert(
  event: JobFinalFailureEvent,
  preferences: RegionalPreferences = DEFAULT_REGIONAL_PREFERENCES,
): FormattedJobFailureAlert {
  const t = createApiTranslator(preferences.locale);
  const format = createApiFormatter(preferences);
  const truncateSuffix = () => t("mail.truncated");
  const safeJobName = sanitizeSubjectFragment(event.jobName);
  const errorSummary = truncateText(
    redactSensitiveText(event.errorMessage),
    MAX_ALERT_ERROR_SUMMARY_CHARS,
    truncateSuffix,
  ).text;
  const safeStackExcerpt = truncateText(
    redactSensitiveText(event.errorStack),
    MAX_ALERT_STACK_EXCERPT_CHARS,
    truncateSuffix,
  ).text;

  const subject = t("mail.jobSubject", { name: safeJobName, id: event.jobId });
  const text = [
    t("mail.jobIntro"),
    "",
    t("mail.jobId", { name: safeJobName, id: event.jobId, group: event.jobGroup }),
    t("mail.handler", { key: event.handlerKey }),
    t("mail.trigger", {
      trigger: t(event.triggerType === JOB_TRIGGER_TYPES.MANUAL ? "mail.manual" : "mail.scheduled"),
    }),
    t("mail.attempts", { made: event.attemptsMade, max: event.maxAttempts }),
    t("mail.failureTime", {
      time: format.dateTime(new Date(event.failedAt), { dateStyle: "medium", timeStyle: "medium" }),
      timezone: preferences.timezone,
    }),
    t("mail.logId", { id: event.logId === null ? t("mail.noLog") : "#" + event.logId }),
    "",
    t("mail.errorSummary"),
    errorSummary,
    "",
    t("mail.stack"),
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
  readonly readPreferences: () => Promise<RegionalPreferences>;
}): JobFinalFailureCallback {
  const { mailer, recipients, readPreferences } = deps;

  return async (event: JobFinalFailureEvent): Promise<void> => {
    const formatted = formatJobFailureAlert(event, await readPreferences());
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
  env: MailAlertEnv,
  settings: Pick<SettingsReader, "get">,
): JobFinalFailureCallback {
  const mailer = createMailNotificationAdapterFromEnv(env);
  const recipients = parseEmailRecipients(env.JOB_ALERT_EMAIL_TO);
  return createJobFailureAlertHandler({
    mailer,
    recipients,
    readPreferences: () => getSystemRegionalPreferences(settings),
  });
}
