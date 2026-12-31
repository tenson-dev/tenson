import type { Database } from "@tenson/db";
import { JOB_TRIGGER_TYPES, PERMISSIONS, redactSensitiveText } from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";

import { truncateText } from "../../lib/async-utils";
import { createApiFormatter, createApiTranslator } from "../../lib/http/i18n";
import { findActiveHumanUserIdsWithPermission } from "../authz/bindings";
import { jobFailed } from "../domain-events/core";
import { defineNotification, defineNotificationTopic } from "../notifications/registry";
import type { JobFinalFailureEvent } from "./worker";

const MAX_ALERT_ERROR_SUMMARY_CHARS = 800;
const MAX_ALERT_STACK_EXCERPT_CHARS = 1_500;

function sanitizeSubjectFragment(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim();
}

export const jobFailureTopic = defineNotificationTopic({
  key: "ops.job_failure",
  group: "ops",
  defaultChannels: ["in_app", "email"],
  labelKey: jobFailed.labelKey,
  descriptionKey: jobFailed.descriptionKey,
});

export function jobFailureNotification(db: Database, externalEmails: () => readonly string[]) {
  return defineNotification({
    event: jobFailed,
    topicKey: jobFailureTopic.key,
    severity: "error",
    actionPermission: PERMISSIONS.MONITOR_JOB_LOG_LIST,
    externalEmails,
    recipients: () =>
      findActiveHumanUserIdsWithPermission(
        db,
        PERMISSIONS.MONITOR_JOB_LIST,
        PERMISSIONS.MONITOR_JOB_LOG_LIST,
      ),
    render: formatJobFailureAlert,
  });
}

export function formatJobFailureAlert(
  event: JobFinalFailureEvent,
  preferences: RegionalPreferences,
  { canAct: canReadLog }: { canAct: boolean },
) {
  const t = createApiTranslator(preferences.locale);
  const format = createApiFormatter(preferences);
  const safeJobName = sanitizeSubjectFragment(redactSensitiveText(event.jobName));
  const title = t("mail.jobSubject", { name: safeJobName, id: event.jobId });
  const lines = [
    t("mail.jobIntro"),
    "",
    t("mail.jobId", { name: safeJobName, id: event.jobId, group: event.jobGroup }),
    t("mail.trigger", {
      trigger: t(event.triggerType === JOB_TRIGGER_TYPES.MANUAL ? "mail.manual" : "mail.scheduled"),
    }),
    t("mail.attempts", { made: event.attemptsMade, max: event.maxAttempts }),
    t("mail.failureTime", {
      time: format.dateTime(new Date(event.failedAt), { dateStyle: "medium", timeStyle: "medium" }),
      timezone: preferences.timezone,
    }),
  ];

  // Job monitoring alone does not grant access to the Job Log or its error details.
  if (!canReadLog) return { title, body: lines.join("\n") };
  const truncateSuffix = () => t("mail.truncated");
  lines.push(
    t("mail.handler", { key: event.handlerKey }),
    t("mail.logId", { id: `#${event.logId}` }),
    "",
    t("mail.errorSummary"),
    truncateText(
      redactSensitiveText(event.errorMessage),
      MAX_ALERT_ERROR_SUMMARY_CHARS,
      truncateSuffix,
    ).text,
    "",
    t("mail.stack"),
    truncateText(
      redactSensitiveText(event.errorStack),
      MAX_ALERT_STACK_EXCERPT_CHARS,
      truncateSuffix,
    ).text,
  );
  return {
    title,
    body: lines.join("\n"),
    actionUrl: `/monitor/jobs?tab=logs&logId=${event.logId}`,
  };
}
