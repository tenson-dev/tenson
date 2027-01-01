import { isPlainRecord, redactSensitiveText } from "@tenson/shared";

import { QUEUE_NAMES } from "../../../lib/infra/bullmq";

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

function summary(...keys: string[]) {
  return (data: unknown) => {
    const fields: Record<string, string | number> = {};
    if (!isPlainRecord(data)) return fields;
    for (const key of keys) {
      const value = data[key];
      // Redis can contain older payloads. Never pass an object through an allowlisted key.
      if (typeof value === "string") fields[key] = redactSensitiveText(value).slice(0, 128);
      if (typeof value === "number") fields[key] = value;
    }
    return fields;
  };
}

function policy(
  managementMode: "redis_retained" | "db_managed",
  relatedRoute: string | null,
  safeSummaryExtractor: ReturnType<typeof summary>,
  allowPause = true,
) {
  return {
    managementMode,
    allowRetryFailed: managementMode === "redis_retained",
    allowPause,
    safeSummaryExtractor,
    relatedRoute,
  };
}

export const QUEUE_OPERATIONS_CATALOG = {
  [QUEUE_NAMES.SCHEDULED_JOBS]: policy(
    "redis_retained",
    "/monitor/jobs",
    summary("jobName", "jobId"),
  ),
  [QUEUE_NAMES.EXPORT_JOBS]: policy(
    "db_managed",
    "/monitor/queues#exports",
    summary("exportJobId", "bizType"),
  ),
  [QUEUE_NAMES.IMPORT_JOBS]: policy(
    "db_managed",
    "/system/users#imports",
    summary("importJobId", "module"),
  ),
  // The one-second scan reconciliation loop owns dispatch and the upload deadline bounds retries.
  [QUEUE_NAMES.FILE_SCANS]: policy("db_managed", "/system/files", summary("fileId")),
  [QUEUE_NAMES.STORAGE_INSPECTIONS]: policy(
    "db_managed",
    "/monitor/diagnostics",
    summary("inspectionId"),
  ),
  [QUEUE_NAMES.ATTACHMENT_PROBES]: policy("db_managed", "/system/files", summary("fileId")),
  [QUEUE_NAMES.ATTACHMENT_TRANSCRIPTIONS]: policy("db_managed", "/system/files", summary("taskId")),
  [QUEUE_NAMES.MAIL]: policy("redis_retained", null, summary("kind", "logId")),
  [QUEUE_NAMES.METERING_INGEST]: policy("redis_retained", "/agent/metering", summary("metricCode")),
  [QUEUE_NAMES.KNOWLEDGE]: policy("db_managed", "/agent/knowledge", summary("id")),
  [QUEUE_NAMES.AGENT_AUTOMATIONS]: policy(
    "redis_retained",
    "/agent/automations",
    summary("automationId", "triggerType"),
  ),
  [QUEUE_NAMES.AGENT_APPROVALS]: policy("db_managed", "/agent/runs?view=approvals", summary("id")),
  [QUEUE_NAMES.AGENT_AUDIT]: policy("redis_retained", "/logs/audit", summary("agentId")),
  [QUEUE_NAMES.AGENT_EVAL_DATASET_RUNS]: policy(
    "db_managed",
    "/agent/runs?view=datasets",
    summary("id"),
  ),
  [QUEUE_NAMES.AGENT_EVALUATION]: policy("db_managed", "/agent/runs?view=quality", summary("kind")),
  [QUEUE_NAMES.NOTIFICATION_DELIVERIES]: policy(
    "db_managed",
    "/monitor/notifications",
    summary("deliveryId"),
  ),
  [QUEUE_NAMES.WEBHOOK_DELIVERIES]: policy("db_managed", "/system/webhooks", summary("deliveryId")),
} satisfies Record<QueueName, ReturnType<typeof policy>>;
