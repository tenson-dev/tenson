export default {
  chatFileRestriction: {
    PROBE_PENDING: "Check before selecting",
    PROBE_FAILED: "Check failed. Try again.",
    NO_TEXT_LAYER: "This PDF has no extractable text. The current model cannot read the pages.",
    PAGE_LIMIT: "This PDF exceeds 500 pages",
    CHARACTER_LIMIT: "This PDF exceeds the text limit",
    INVALID_DOCUMENT: "The PDF is damaged, password-protected or invalid",
    PIXEL_LIMIT: "Image exceeds 40 megapixels",
    INVALID_MEDIA: "The recording is damaged or has the wrong format.",
    NO_AUDIO_TRACK: "No readable audio track was found.",
    DURATION_LIMIT: "Audio and video must be 10 minutes or shorter.",
    TRANSCRIPTION_UNAVAILABLE: "A transcription model is required to send audio and video.",
    INVALID_IMAGE: "The image is damaged or has an invalid format",
    MODEL_UNSUPPORTED: "This model cannot read this file",
    SCAN_PENDING: "Scanning file",
    UNSUPPORTED_FORMAT: "This file format is unavailable in this chat",
    SIZE_LIMIT: "This file exceeds the size limit for this chat",
  },
  knowledge: { name: "Knowledge Bases", document: "Documents" },
  attachmentExample: {
    name: "Attachment example",
    body: "Main document",
    supplements: "Supporting materials",
  },
  runReport: {
    title: "Run Evidence",
    count: "{count} runs",
    auth: "Authorization Snapshot",
    tools: "Tool calls",
    cached: "Cache hit",
    sources: "Knowledge Base citations",
    masked: "[REDACTED] You cannot view this excerpt.",
    approvals: "HITL approvals",
    diff: "Argument diff (− original, + edited)",
  },
  agentThreadExport: {
    untitled: "Untitled conversation",
    exportedAt: "Exported at",
    updatedAt: "Last updated",
    timeZone: "Time Zone",
    empty: "_No exportable conversation content._",
    roleUser: "User",
    roleAssistant: "Assistant",
    attachmentsHeading: "Attachments:",
    attachmentUnavailable: "Attachment unavailable or no longer accessible",
    sourcesHeading: "Sources & artifacts:",
    exportSummary: "Export file: {fileName} ({totalRows} rows)",
    sourceDocument: "Document source: File #{fileIndex} ({positions})",
    sourceDocumentStatus: "Document source: File #{fileIndex} ({status})",
    sourceSheet: "Sheet #{sheet}",
  },
  domainEvents: {
    agent: {
      definition: {
        published: { label: "Agent Definition published", description: "A new version is live." },
        rolled_back: {
          label: "Agent Definition rolled back",
          description: "A historical configuration was published as a new version.",
        },
      },
    },
    groups: {
      agent: "Agents",
      user: "Users",
      role: "Roles",
      department: "Departments",
      notice: "Notices",
    },
    user: {
      created: { label: "User created", description: "A User or Service Account was created." },
      updated: { label: "User updated", description: "A User profile changed." },
      status_changed: {
        label: "User status changed",
        description: "A User was enabled or disabled.",
      },
      deleted: { label: "User deleted", description: "A User was removed." },
    },
    role: {
      created: { label: "Role created", description: "A new Role was added." },
      updated: { label: "Role updated", description: "Role settings changed." },
      deleted: { label: "Role deleted", description: "A Role was removed." },
    },
    department: {
      created: {
        label: "Department created",
        description: "A Department was added to the organization.",
      },
      updated: {
        label: "Department updated",
        description: "Department details or its parent changed.",
      },
      deleted: {
        label: "Department deleted",
        description: "A Department was removed from the organization.",
      },
    },
    notice: {
      published: { label: "Notice published", description: "An administrator published a Notice." },
    },
  },
  securityCritical: {
    title: "Critical security notifications",
    description: "Urgent updates about account security or compliance.",
  },
  notificationDeliveryErrors: {
    transportRejected: "Notification transport did not accept the message",
    outcomeUnknown: "Notification Delivery outcome unknown after interruption",
    preparationFailed: "Failed to prepare the notification for delivery.",
  },
  notificationChannels: { email: "Email", inApp: "In-app notifications" },
  jobFailureAlert: {
    title: "Scheduled Job failures",
    description: "Notify me when a Scheduled Job fails with no further retries.",
  },
  exportResult: {
    failedLabel: "Export failed",
    failedTitle: "Export failed: “{fileName}”",
    failedBody: "See My exports for details about the failure.",
    title: "Export results",
    description: "Notify me when an export completes or fails.",
    completedLabel: "Export completed",
    completedTitle: "Export “{fileName}” is ready",
    completedBody: "Download the file from My exports before it expires.",
  },
  webhookAlert: {
    description: "The Outbound Webhook delivery failure rate exceeded the configured threshold.",
    title: "Webhook health alerts",
    body: "In the last {minutes} minutes, {failed} of {total} completed deliveries for “{name}” became dead letters. The failure rate exceeded {threshold}%.",
  },
  cacheNamespaces: {
    notificationCooldown: {
      label: "Notification cooldowns",
      description: "Limit repeated notifications by topic and deduplication key.",
    },
    agent: {
      label: "Conversations",
      description: "Protected conversation locks and active responses.",
    },
    metering: {
      label: "Usage quotas",
      description: "Protected usage counters and request windows.",
    },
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
    storageInspection: {
      label: "Storage inspection lock",
      description: "Prevents concurrent inspections of the shared bucket (read-only).",
    },
    jobLock: {
      label: "Scheduled Job locks",
      description: "Protected, read-only per-job distributed mutex locks preventing overlap.",
    },
    serverNodes: {
      label: "Server node heartbeats",
      description: "Read-only, redacted API and Worker telemetry snapshots",
    },
    mcpOAuthState: {
      label: "MCP authorizations",
      description: "Pending personal MCP authorization requests",
    },
    ssoState: { label: "SSO requests", description: "Pending single sign-on requests" },
    sseReplay: {
      label: "Realtime event replay buffer",
      description:
        "Protected, read-only bounded event replay buffers for Last-Event-ID reconnection.",
    },
  },
  automationResult: {
    failed: "Automation failed",
    paused: "Automation paused automatically",
    failedTitle: "{name} failed",
    pausedTitle: "{name} was paused automatically",
    title: "Agent automations",
    description:
      "Briefings follow each automation’s delivery settings. Failures and automatic pauses always appear in your inbox.",
    completed: "Automation completed",
  },
  approvalOutcome: {
    title: "Approval results",
    description: "Notify me when a request is approved, rejected or expires.",
    approved: "Request approved",
    rejected: "Request rejected",
    expired: "Request expired",
    body: "Review the decision in your approval history.",
  },
  approvalPending: {
    title: "Pending approvals",
    description: "Notify me when an action needs my approval.",
  },
  automations: {
    agentEmailUnavailable: "Email is not configured. Summary not sent.",
    agentEmailFailed: "Email delivery failed",

    agentQuota: "Your AI quota has been exhausted",
    approvalTitle: "Approval needed for {tool}",
    approvalBody: "An agent requested approval to run {tool}. Review by {time}.",
    accessLost: "Automation paused because the User or agent no longer has access.",
    failureLimit: "Automation paused after five consecutive failures.",
    agentFailed: "Agent run failed",
    agentCompleted: "Agent run completed",
  },
  jobLogs: {
    expiredApprovals: "Expired approvals cancelled: {count}",
    usageRollup: "Usage records aggregated: {count}",
    timedOut: "Scheduled Job timed out after {milliseconds} ms",
    staleRecovered:
      "Automatically recovered stale running Job Log after worker process interruption",
    exportCleanup: {
      preview:
        "[dryRun] Export cleanup preview ({days} days of retention, source={source}). Found {scannedExportJobCount} expired Export Jobs. Scanned {scannedFileCount} files and skipped {skippedFileCount}. {eligibleFileCount} files are eligible for cleanup.",
      completed:
        "Export Job and temporary file cleanup (retention: {days} days, source={source}). Scanned {scannedExportJobCount} Export Jobs and {scannedFileCount} files, deleted {deletedObjectCount} objects, marked {updatedExportJobCount} Export Jobs as expired and {updatedFileCount} files as cleaned. Skipped {skippedFileCount} files, failed to delete {failedFileCount}.",
      timeoutProgress:
        "Confirmed before timeout: scanned {scannedExportJobCount} Export Jobs and {scannedFileCount} files, deleted {deletedObjectCount} objects, marked {updatedExportJobCount} Export Jobs as expired and {updatedFileCount} files as cleaned. Skipped {skippedFileCount} files, failed to delete {failedFileCount}. In-flight operations may still finish.",
    },
    logCleanup: {
      audit: "Audit Logs",
      login: "Login Logs",
      job: "Job Logs",
      notification: "Personal Notifications",
      delivery: "Notification Deliveries",
      unknownRetention: "Retention period undetermined",
      pending: "Pending",
      processing: "In progress",
      skipped: "Skipped",
      processed: "Completed",
      keepForever: "Kept indefinitely",
      invalidRetention: "Invalid System Config {key} (source=config)",
      retention: "Retention: {days} days (source={source})",
      tableSummary: "{label}: {policy}, scanned {scanned}, deleted {deleted}, {outcome}",
      tableSummaryArchived:
        "{label}: {policy}, scanned {scanned}, archived {archived} ({files} files), deleted {deleted}, {outcome}",
      archiveStorageUnconfigured:
        "Log cold archive is enabled but object storage is not configured; skipped deletion to prevent data loss.",
      truncated: "Per-table deletion limit reached (truncated: true)",
      tableFailed: "Failed: {error}",
      timeoutProgress:
        "Progress confirmed before timeout. In-flight database operations may still finish.",
      failed: "Log retention cleanup failed",
      completed: "Log retention cleanup completed",
    },
    authCleanup: {
      completed: "Expired authentication records cleanup completed.",
      timeoutProgress:
        "Progress confirmed before timeout. An in-flight database operation may still finish.",
      sessions: "Sessions",
      resetTokens: "Password reset tokens",
      mfaChallenges: "MFA challenges",
      pending: "{label} pending cleanup: {count}",
      deleted: "{label} deleted: {count}",
    },
    agentHistoryCleanup:
      "AI history cleanup completed: deleted {runs} Agent Runs, {evaluations} evaluations, and {threads} archived threads.",
    agentHistoryCleanupDryRun:
      "[dryRun] AI history cleanup preview: {runs} Agent Runs, {evaluations} evaluations, and {threads} archived threads pending cleanup.",
  },
  jobHandlers: {
    usageRollup: {
      name: "Aggregate daily usage",
      description: "Add newly received usage to daily totals by UTC date.",
      payloadHint: "No parameters required.",
    },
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
        "Deletes expired Audit Logs, Login Logs, personal Notifications, and terminal Job Logs and Notification Deliveries in batches.",
      payloadHint:
        "Set dryRun to true to preview the cleanup. Optional fields are auditRetentionDays, loginRetentionDays, jobRetentionDays, batchSize, and maxDeletePerTable.",
    },
    cleanupExpiredApprovals: {
      name: "Cancel expired approvals",
      description:
        "Cancel expired write approvals, stop suspended runs and record the outcome in the audit log.",
      payloadHint: "No parameters required.",
    },
    cleanupExpiredAuthRecords: {
      name: "Clean up expired authentication records",
      description: "Deletes expired Sessions and password reset tokens in batches.",
      payloadHint:
        "Set dryRun to true to preview the cleanup. batchSize and maxDeletePerTable are optional.",
    },
    cleanupExpiredAgentHistory: {
      name: "Clean up expired AI history",
      description:
        "Deletes expired terminal Agent Runs, evaluations, and archived threads in batches according to their retention settings.",
      payloadHint:
        "Set dryRun to true to preview the cleanup. Optional fields are runsRetentionDays, evaluationsRetentionDays, archivedThreadsRetentionDays, batchSize, and maxDeletePerTable.",
    },
  },
};
