export default {
  cacheNamespaces: {
    authz: {
      label: "Authorization Snapshot",
      description: "Cached permission codes and Data Scope snapshots.",
    },
    dict: {
      label: "Data dictionaries",
      description: "Active dictionary items cached by dictionary code.",
    },
    config: {
      label: "System settings",
      description: "Cached runtime system settings. Sensitive values are masked.",
    },
    rateLimit: {
      label: "API rate limits",
      description: "Fixed-window counters for API rate-limit tiers.",
    },
    idempotency: {
      label: "Idempotency",
      description:
        "Idempotency-Key locks and response snapshots for writes. Sensitive fields are masked.",
    },
    bull: {
      label: "Job scheduling queues",
      description: "Protected, read-only queue metadata for scheduled and background jobs.",
    },
  },
  jobLogs: {
    timedOut: "Scheduled Job timed out after {milliseconds} ms",
    authCleanup: {
      completed: "Expired authentication records cleanup completed.",
      timeoutProgress:
        "Progress confirmed before timeout. An in-flight database operation may still finish.",
      sessions: "Sessions",
      resetTokens: "Password reset tokens",
      pending: "{label} pending cleanup: {count}",
      deleted: "{label} deleted: {count}",
    },
  },
  jobHandlers: {
    systemHealthCheck: {
      name: "System health check",
      description: "Checks PostgreSQL and Redis connectivity and returns a health summary.",
      payloadHint: "Use includeDatabase and includeRedis to choose which dependencies to check.",
    },
    cleanupExpiredExports: {
      name: "Clean up expired exports and temporary files",
      description:
        "Removes expired export files, import error reports, and uploads that were never confirmed. Uses sys.export.retentionDays unless retentionDays is specified.",
      payloadHint:
        "Set dryRun to true to preview the cleanup. Set retentionDays to override the system setting.",
    },
    cleanupExpiredLogs: {
      name: "Clean up expired logs",
      description:
        "Deletes expired Audit Logs, Login Logs, and completed Job Logs in batches according to their retention periods.",
      payloadHint:
        "Set dryRun to true to preview the cleanup. Optional fields are auditRetentionDays, loginRetentionDays, jobRetentionDays, batchSize, and maxDeletePerTable.",
    },
    cleanupExpiredAuthRecords: {
      name: "Clean up expired authentication records",
      description: "Deletes expired Sessions and password reset tokens in batches.",
      payloadHint:
        "Set dryRun to true to preview the cleanup. batchSize and maxDeletePerTable are optional.",
    },
  },
};
