import { JOB_TRIGGER_TYPES, redactSensitiveText } from "@tenson/shared";
import { DEFAULT_REGIONAL_PREFERENCES, type RegionalPreferences } from "@tenson/shared/i18n";

import { truncateText } from "../../lib/async-utils";
import { createApiFormatter, createApiTranslator } from "../../lib/http/i18n";
import type { MailMessage } from "../../lib/infra/mail";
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
  const safeJobName = sanitizeSubjectFragment(redactSensitiveText(event.jobName));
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
    t("mail.logId", { id: `#${event.logId}` }),
    "",
    t("mail.errorSummary"),
    errorSummary,
    "",
    t("mail.stack"),
    safeStackExcerpt,
  ].join("\n");

  return { subject, text, errorSummary };
}

/** Capture the effective Locale and Time Zone when the Scheduled Job failure is recorded. */
export function createJobFailureAlertHandler(deps: {
  readonly enqueue: (message: Omit<MailMessage, "to">, logId: number) => Promise<void>;
  readonly readPreferences: () => Promise<RegionalPreferences>;
}): JobFinalFailureCallback {
  return async (event: JobFinalFailureEvent): Promise<void> => {
    const formatted = formatJobFailureAlert(event, await deps.readPreferences());
    await deps.enqueue(
      {
        subject: formatted.subject,
        text: formatted.text,
        context: { jobId: event.jobId, logId: event.logId, attemptsMade: event.attemptsMade },
      },
      event.logId,
    );
  };
}
