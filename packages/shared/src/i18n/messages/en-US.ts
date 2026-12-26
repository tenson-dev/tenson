import type { DataScope } from "../../data-scope";
import { type AuditActionModuleValue, PERMISSIONS, type PermissionCode } from "../../permissions";
import validation from "./validation/en-US";

export default {
  permissions: {
    [PERMISSIONS.SYSTEM]: "System administration",
    [PERMISSIONS.SYSTEM_DEPT_LIST]: "Departments",
    [PERMISSIONS.SYSTEM_DEPT_CREATE]: "Add department",
    [PERMISSIONS.SYSTEM_DEPT_UPDATE]: "Edit department",
    [PERMISSIONS.SYSTEM_DEPT_DELETE]: "Delete department",
    [PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE]: "Access Diagnosis",
    [PERMISSIONS.SYSTEM_ROLE_LIST]: "Roles",
    [PERMISSIONS.SYSTEM_ROLE_CREATE]: "Add role",
    [PERMISSIONS.SYSTEM_ROLE_UPDATE]: "Edit role",
    [PERMISSIONS.SYSTEM_ROLE_DELETE]: "Delete role",
    [PERMISSIONS.SYSTEM_USER_LIST]: "Users",
    [PERMISSIONS.SYSTEM_USER_CREATE]: "Add user",
    [PERMISSIONS.SYSTEM_USER_UPDATE]: "Edit user",
    [PERMISSIONS.SYSTEM_USER_DELETE]: "Delete user",
    [PERMISSIONS.SYSTEM_USER_RESET_PASSWORD]: "Reset password",
    [PERMISSIONS.SYSTEM_USER_MANAGE_API_KEYS]: "Manage service account API keys",
    [PERMISSIONS.SYSTEM_USER_RESET_MFA]: "Reset multi-factor authentication",
    [PERMISSIONS.SYSTEM_USER_IMPERSONATE]: "Impersonate user",
    [PERMISSIONS.SYSTEM_USER_VIEW_PHONE]: "View unmasked phone number",
    [PERMISSIONS.SYSTEM_USER_EXPORT]: "Export users",
    [PERMISSIONS.SYSTEM_USER_IMPORT]: "Import users",
    [PERMISSIONS.SYSTEM_DICT_LIST]: "Dictionaries",
    [PERMISSIONS.SYSTEM_DICT_CREATE]: "Add dictionary",
    [PERMISSIONS.SYSTEM_DICT_UPDATE]: "Edit dictionary",
    [PERMISSIONS.SYSTEM_DICT_DELETE]: "Delete dictionary",
    [PERMISSIONS.SYSTEM_DICT_REFRESH]: "Refresh dictionary cache",
    [PERMISSIONS.SYSTEM_CONFIG_LIST]: "System parameters",
    [PERMISSIONS.SYSTEM_CONFIG_CREATE]: "Add parameter",
    [PERMISSIONS.SYSTEM_CONFIG_UPDATE]: "Edit parameter",
    [PERMISSIONS.SYSTEM_CONFIG_DELETE]: "Delete parameter",
    [PERMISSIONS.SYSTEM_SETTING_READ]: "System settings",
    [PERMISSIONS.SYSTEM_SETTING_UPDATE]: "Update system settings",
    [PERMISSIONS.SYSTEM_NOTICE_LIST]: "Notices",
    [PERMISSIONS.SYSTEM_NOTICE_CREATE]: "Add notice",
    [PERMISSIONS.SYSTEM_NOTICE_UPDATE]: "Edit notice",
    [PERMISSIONS.SYSTEM_NOTICE_DELETE]: "Delete notice",
    [PERMISSIONS.SYSTEM_NOTICE_PUBLISH]: "Publish and withdraw notices",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ]: "View attachment example records",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE]: "Create attachment example records",
    [PERMISSIONS.SYSTEM_FILE_LIST]: "File management",
    [PERMISSIONS.SYSTEM_FILE_UPLOAD]: "Upload managed files",
    [PERMISSIONS.SYSTEM_FILE_DOWNLOAD]: "Download managed files",
    [PERMISSIONS.SYSTEM_FILE_DELETE]: "Delete standalone files",
    [PERMISSIONS.SYSTEM_WEBHOOK_LIST]: "Webhooks",
    [PERMISSIONS.SYSTEM_WEBHOOK_CREATE]: "Add webhook",
    [PERMISSIONS.SYSTEM_WEBHOOK_UPDATE]: "Edit and rotate webhooks",
    [PERMISSIONS.SYSTEM_WEBHOOK_DELETE]: "Delete webhook",
    [PERMISSIONS.SYSTEM_WEBHOOK_TEST]: "Send test webhook event",
    [PERMISSIONS.SYSTEM_WEBHOOK_REPLAY]: "Replay webhook delivery",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE]: "Edit attachment example records",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE]: "Delete attachment example records",
    [PERMISSIONS.AGENT]: "AI Agent",
    [PERMISSIONS.AGENT_CODE_EXECUTE]: "Run code in a sandbox",
    [PERMISSIONS.AGENT_CHAT]: "Chat",
    [PERMISSIONS.AGENT_MODEL_LIST]: "Model Management",
    [PERMISSIONS.AGENT_MODEL_CREATE]: "Add Model",
    [PERMISSIONS.AGENT_MODEL_UPDATE]: "Edit Models and Connections",
    [PERMISSIONS.AGENT_MODEL_DELETE]: "Delete Model",
    [PERMISSIONS.AGENT_MODEL_PULL]: "Download Ollama Models",
    [PERMISSIONS.AGENT_MODEL_TEST]: "Test Models and Connections",
    [PERMISSIONS.AGENT_KNOWLEDGE_LIST]: "Knowledge Bases",
    [PERMISSIONS.AGENT_KNOWLEDGE_CREATE]: "Create knowledge base",
    [PERMISSIONS.AGENT_KNOWLEDGE_UPDATE]: "Update knowledge base",
    [PERMISSIONS.AGENT_KNOWLEDGE_DELETE]: "Delete knowledge base",
    [PERMISSIONS.AGENT_DEFINITION_LIST]: "Agents",
    [PERMISSIONS.AGENT_DEFINITION_CREATE]: "Create Agent",
    [PERMISSIONS.AGENT_DEFINITION_UPDATE]: "Update Agent",
    [PERMISSIONS.AGENT_DEFINITION_DELETE]: "Delete Agent",
    [PERMISSIONS.AGENT_SKILL_LIST]: "Skills",
    [PERMISSIONS.AGENT_SKILL_CREATE]: "Add skill",
    [PERMISSIONS.AGENT_SKILL_UPDATE]: "Edit skill",
    [PERMISSIONS.AGENT_SKILL_DELETE]: "Delete skill",
    [PERMISSIONS.AGENT_MCP_LIST]: "MCP Servers",
    [PERMISSIONS.AGENT_MCP_CREATE]: "Add MCP Tool Source",
    [PERMISSIONS.AGENT_MCP_UPDATE]: "Edit MCP Tool Source",
    [PERMISSIONS.AGENT_MCP_DELETE]: "Delete MCP Tool Source",
    [PERMISSIONS.AGENT_MCP_TEST]: "Test MCP Tool Source",
    [PERMISSIONS.AGENT_AUTOMATION_LIST]: "Automations",
    [PERMISSIONS.AGENT_AUTOMATION_CREATE]: "Create automation",
    [PERMISSIONS.AGENT_AUTOMATION_UPDATE]: "Edit automation",
    [PERMISSIONS.AGENT_AUTOMATION_DELETE]: "Delete automation",
    [PERMISSIONS.AGENT_AUTOMATION_RUN]: "Run automation",
    [PERMISSIONS.AGENT_RUN_LIST]: "Runs & Approvals",
    [PERMISSIONS.AGENT_RUN_EXPORT]: "Export Run Evidence",
    [PERMISSIONS.AGENT_SETTING_READ]: "Agent Settings",
    [PERMISSIONS.AGENT_SETTING_UPDATE]: "Update agent settings",
    [PERMISSIONS.AGENT_EVALUATION_LIST]: "View evaluation datasets",
    [PERMISSIONS.AGENT_EVALUATION_CREATE]: "Create evaluation datasets",
    [PERMISSIONS.AGENT_EVALUATION_UPDATE]: "Edit evaluation datasets",
    [PERMISSIONS.AGENT_EVALUATION_DELETE]: "Delete evaluation datasets",
    [PERMISSIONS.AGENT_EVALUATION_RUN]: "Run regression tests",
    [PERMISSIONS.AGENT_METERING_LIST]: "Usage & Quotas",
    [PERMISSIONS.AGENT_METERING_CREATE]: "Add AI quota",
    [PERMISSIONS.AGENT_METERING_UPDATE]: "Edit AI quota",
    [PERMISSIONS.AGENT_METERING_DELETE]: "Delete AI quota",
    [PERMISSIONS.LOG]: "Logs",
    [PERMISSIONS.LOG_AUDIT_LIST]: "Audit logs",
    [PERMISSIONS.LOG_AUDIT_EXPORT]: "Export audit logs",
    [PERMISSIONS.LOG_LOGIN_LIST]: "Login logs",
    [PERMISSIONS.LOG_LOGIN_EXPORT]: "Export login logs",
    [PERMISSIONS.MONITOR]: "System monitoring",
    [PERMISSIONS.MONITOR_ONLINE_LIST]: "Online users",
    [PERMISSIONS.MONITOR_ONLINE_REVOKE]: "Revoke session",
    [PERMISSIONS.MONITOR_CACHE_LIST]: "Cache monitoring",
    [PERMISSIONS.MONITOR_CACHE_DELETE]: "Clear cache",
    [PERMISSIONS.MONITOR_SERVER_VIEW]: "Server monitoring",
    [PERMISSIONS.MONITOR_JOB_LIST]: "Scheduled jobs",
    [PERMISSIONS.MONITOR_JOB_CREATE]: "Add scheduled job",
    [PERMISSIONS.MONITOR_JOB_UPDATE]: "Edit and toggle scheduled jobs",
    [PERMISSIONS.MONITOR_JOB_DELETE]: "Delete scheduled job",
    [PERMISSIONS.MONITOR_JOB_RUN]: "Run scheduled job now",
    [PERMISSIONS.MONITOR_JOB_LOG_LIST]: "Job logs",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW]: "System diagnostics",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT]: "Export diagnostic snapshot",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT]: "Start storage inspection",
    [PERMISSIONS.MONITOR_QUEUE_LIST]: "Queue monitor",
    [PERMISSIONS.MONITOR_QUEUE_OPERATE]: "Retry jobs and pause or resume queues",
  } satisfies Record<PermissionCode, string>,
  auditModules: {
    "me:": "Personal center",
    "system:user:": "Users",
    "system:role:": "Roles",
    "system:dept:": "Departments",
    "system:dict:": "Dictionaries",
    "system:config:": "System parameters",
    "system:setting:": "System settings",
    "system:notice:": "Notices",
    "example:attachment:": "Attachment examples",
    "system:file:": "File storage",
    "system:webhook:": "Webhooks",
    "agent:": "AI Agent",
    "system:export:": "Exports",
    "system:session:": "Session switching",
    "monitor:online:": "Online users",
    "monitor:cache:": "Cache monitoring",
    "monitor:job:": "Scheduled jobs",
    "monitor:diagnostics:": "System diagnostics",
    "monitor:queue:": "Queue monitor",
  } satisfies Record<AuditActionModuleValue, string>,
  cronPresets: {
    "* * * * *": { label: "Every minute", description: "Run at the start of every minute" },
    "*/5 * * * *": { label: "Every 5 minutes", description: "Run every 5 minutes" },
    "*/15 * * * *": { label: "Every 15 minutes", description: "Run every 15 minutes" },
    "0 * * * *": { label: "Hourly", description: "Run at the start of every hour" },
    "0 2 * * *": { label: "Daily at 02:00", description: "Run maintenance daily at 02:00" },
    "30 3 * * *": { label: "Daily at 03:30", description: "Run cleanup daily at 03:30" },
    "0 4 * * 1": { label: "Mondays at 04:00", description: "Run every Monday at 04:00" },
    "0 0 1 * *": {
      label: "First of the month at 00:00",
      description: "Run at midnight on the first day of every month",
    },
  },
  dataScopes: {
    ALL: "All data",
    CUSTOM: "Selected departments",
    DEPT: "Own department only",
    DEPT_AND_CHILD: "Own department and subdepartments",
    SELF: "Own records only",
  } satisfies Record<DataScope, string>,
  sessionRevocation: {
    forced: "An administrator signed you out of this session. Please sign in again.",
    forcedAll: "An administrator signed you out of all active sessions. Please sign in again.",
    ownDevice: "This device was signed out from Account Security. Please sign in again.",
    passwordChanged: "Your password changed, and this device was signed out. Please sign in again.",
    passwordReset: "Your password was reset. Sign in with your new password.",
    mfaReset:
      "An administrator reset your multi-factor authentication and signed you out. Please sign in again.",
    banned: "An administrator disabled your account and ended this session.",
    bannedWithReason: "An administrator disabled your account ({reason}) and ended this session.",
    deleted: "An administrator deleted your account and ended this session.",
    operatorRevoked: "An administrator signed out the impersonating user and ended this session.",
  },
  settings: {
    groups: {
      general: "General",
      branding: "Branding",
      security: "Security",
      retention: "Data retention",
      webhook: "Webhook health alerts",
      limits: "Export & storage limits",
      agent: "Chat & runtime",
      agentMemory: "Agent Memory",
      agentMedia: "Attachments & dictation",
      agentGovernance: "Automations & evaluation",
    },
    fields: {
      logoUrl: {
        label: "Site logo",
        description:
          "Shown on sign-in and the dashboard. Enter an HTTPS image URL or a path on this site.",
      },
      faviconUrl: {
        label: "Browser tab icon",
        description:
          "Enter an HTTPS image URL or a path on this site. Leave blank to use the default icon.",
      },
      loginSubtitle: {
        label: "Sign-in subtitle",
        description: "Shown below the sign-in heading. Leave blank to use the default text.",
      },
      loginBackgroundUrl: {
        label: "Sign-in background image",
        description:
          "Enter an HTTPS image URL or a path on this site. Leave blank to use the default background.",
      },
      footerCopyright: {
        label: "Footer copyright",
        description: "Shown in the footer on sign-in and the dashboard.",
      },
      primaryColor: {
        label: "Primary color",
        description: "Applies to primary buttons, active navigation and focus indicators.",
        options: { default: "Default", blue: "Blue", emerald: "Emerald" },
      },
      radiusPreset: {
        label: "Corner radius",
        description: "Adjusts the corners of controls, panels and dialogs.",
        options: { default: "Default", compact: "Compact", rounded: "Rounded" },
      },
      exportRetentionDays: {
        label: "Export file retention days",
        description:
          "How long asynchronous export files remain in object storage. Enter a whole number from 1 to 365.",
      },
      alertWindowMinutes: {
        label: "Window (minutes)",
        description: "Count non-test deliveries that finished within this period.",
      },
      alertFailureRateThreshold: {
        label: "Failure threshold (%)",
        description: "Alert when the percentage of dead letters exceeds this value.",
      },
      alertMinDeliveries: {
        label: "Minimum deliveries",
        description: "Require this many completed deliveries before evaluating alerts.",
      },
      alertCooldownMinutes: {
        label: "Cooldown (minutes)",
        description: "Minimum time between alerts for the same subscription.",
      },
      exportMaxRows: {
        label: "Maximum rows per export",
        description:
          "Maximum number of rows allowed in a single synchronous export or Export Job. Set to 0 for unlimited.",
      },
      storageMaxBytes: {
        label: "Managed file storage limit (bytes)",
        description: "Maximum total occupied capacity for managed files. Set to 0 for unlimited.",
      },
      allowSessionModelOverride: {
        label: "Allow session model and reasoning effort override",
        description:
          "When enabled, users can temporarily pick another enabled chat model and supported reasoning effort in Agent Workspace and the AI copilot.",
      },
      agentChatEnabled: {
        label: "Enable chat service",
        description:
          "When disabled, new chat requests return service unavailable while administrators can still manage models and settings.",
      },
      agentStopAfterWrite: {
        label: "Stop turn after write tool by default",
        description:
          "When enabled, finish the current turn right after an approved write tool executes instead of continuing model calls.",
      },
      agentRunDeadlineSeconds: {
        label: "Single run timeout (seconds)",
        description:
          "Maximum execution duration for one conversation turn, from 30 to 1800 seconds.",
      },
      agentApprovalTimeoutMinutes: {
        label: "Chat approval timeout (minutes)",
        description:
          "How long a pending write approval in interactive chat remains valid before expiring, from 5 to 10080 minutes.",
      },
      agentApprovalNotifyDelaySeconds: {
        label: "Live approval notification delay (seconds)",
        description:
          "Delay before sending an offline approval notification during an active chat session, from 0 to 300 seconds.",
      },
      agentMaxVisibleSkills: {
        label: "Maximum visible skills per turn",
        description:
          "Maximum number of available Agent Skills exposed to the model per turn, from 1 to 50.",
      },
      agentToolCacheTtlSeconds: {
        label: "Read-only tool cache TTL (seconds)",
        description:
          "How long read-only tool outputs are cached for the same User and arguments, from 0 to 300 seconds. Set to 0 to disable.",
      },
      agentDefaultContextWindow: {
        label: "Default context window for unlisted models",
        description:
          "Fallback token budget when a model has no configured context window and is not in the built-in catalog, from 4096 to 1048576.",
      },
      agentCompactionTriggerPercent: {
        label: "Context compaction trigger (%)",
        description:
          "Trigger conversation summary compaction when estimated history reaches this percentage of available context, from 50 to 95.",
      },
      agentCompactionTimeoutSeconds: {
        label: "Context summary timeout (seconds)",
        description:
          "Maximum time to wait for a compaction summary before falling back to oldest-turn eviction, from 5 to 120 seconds.",
      },
      agentMemoryRecallTopK: {
        label: "Memories recalled per turn",
        description:
          "Maximum number of personal Agent Memories injected into context per turn, from 1 to 20.",
      },
      agentMemoryMinScorePercent: {
        label: "Minimum memory recall score (%)",
        description: "Minimum combined relevance score required to recall a memory, from 0 to 95.",
      },
      agentMemoryRecencyHalfLifeDays: {
        label: "Memory recency half-life (days)",
        description: "Number of days for a memory's recency score to decay by half, from 1 to 365.",
      },
      agentMemoryMaxExtractPerTurn: {
        label: "Maximum memories extracted per turn",
        description:
          "Maximum number of new or updated memory items extracted from one User message, from 1 to 10.",
      },
      agentMemoryMaxItemsPerOwner: {
        label: "Maximum memories per owner",
        description:
          "Maximum retained Agent Memories per owner scope, from 0 to 2000. Lowest-importance oldest entries are pruned when exceeded; 0 means unlimited.",
      },
      agentAttachmentMaxFiles: {
        label: "Maximum attachments per message",
        description: "Maximum number of files attached to a single chat message, from 1 to 10.",
      },
      agentAttachmentMaxPdfPages: {
        label: "Maximum PDF pages",
        description: "Maximum page count allowed for PDF chat attachments, from 1 to 1000.",
      },
      agentAttachmentMaxAudioSeconds: {
        label: "Maximum audio attachment duration (seconds)",
        description:
          "Maximum duration allowed for audio chat attachments, from 30 to 3600 seconds.",
      },
      agentAttachmentInlineCharacters: {
        label: "Inline document character budget",
        description:
          "Maximum characters of document content inlined directly into model context before switching to on-demand reads, from 2000 to 64000.",
      },
      agentAttachmentReadTurnCharacters: {
        label: "Attachment read budget per turn (characters)",
        description:
          "Maximum total characters read via attachment tools during one turn, from 4000 to 64000.",
      },
      agentDictationMaxSizeMb: {
        label: "Voice dictation max size (MiB)",
        description: "Maximum audio upload size for voice dictation, from 1 to 20 MiB.",
      },
      agentDictationMaxDurationSeconds: {
        label: "Voice dictation max duration (seconds)",
        description: "Maximum recording duration for voice dictation, from 10 to 600 seconds.",
      },
      agentAutomationMaxPerUser: {
        label: "Maximum automations per User",
        description:
          "Maximum number of personal Agent Automations one User can create, from 1 to 500.",
      },
      agentAutomationMaxConsecutiveFailures: {
        label: "Auto-pause after consecutive failures",
        description:
          "Automatically pause an automation and notify its owner after this many consecutive failures, from 1 to 50.",
      },
      agentAutomationDefaultTimeoutSeconds: {
        label: "Default automation timeout (seconds)",
        description:
          "Default run timeout applied when creating a new Agent Automation, from 10 to 1800 seconds.",
      },
      agentAutomationDefaultApprovalTimeoutMinutes: {
        label: "Default automation approval timeout (minutes)",
        description:
          "Default approval expiration applied when creating a new Agent Automation, from 1 to 10080 minutes.",
      },
      agentEvaluationJudgeTimeoutSeconds: {
        label: "Evaluation judge timeout (seconds)",
        description:
          "Maximum time to wait for the evaluation model to score a reply, from 5 to 120 seconds.",
      },
      agentEvaluationJudgeMaxChars: {
        label: "Evaluation input/output character cap",
        description:
          "Maximum characters kept for each prompt and answer sent to the evaluation model, from 512 to 16384.",
      },
      agentEvaluationPassThresholdPercent: {
        label: "Evaluation pass threshold (%)",
        description:
          "Minimum percentage score for an automated judge evaluation to count as passed, from 1 to 100.",
      },
      agentEvaluationExtraCriteria: {
        label: "Additional evaluation rubric",
        description:
          "Optional business criteria appended to relevance judging (up to 2000 characters) without overriding built-in safety rules.",
      },
      agentMeteringEnforcementMode: {
        label: "AI Metering enforcement mode",
        description:
          "Control quota checks and usage accounting: enforce blocks over-quota requests; observe records usage without blocking; off disables metering.",
        options: {
          off: "Off",
          observe: "Observe only",
          enforce: "Enforce",
        },
      },
      auditRetentionDays: {
        label: "Audit Log retention days",
        description: "Enter a whole number from 0 to 3650. Use 0 to keep Audit Logs indefinitely.",
      },
      loginRetentionDays: {
        label: "Login Log retention days",
        description: "Enter a whole number from 0 to 3650. Use 0 to keep Login Logs indefinitely.",
      },
      jobRetentionDays: {
        label: "Job Log retention days",
        description: "Enter a whole number from 0 to 3650. Use 0 to keep Job Logs indefinitely.",
      },
      agentRunsRetentionDays: {
        label: "Agent Run retention days",
        description:
          "How long finished Agent Runs and resolved interrupts are kept (0 to 3650). Use 0 to keep indefinitely; active runs are never removed.",
      },
      agentEvaluationsRetentionDays: {
        label: "Agent evaluation retention days",
        description:
          "How long quality evaluation and feedback records are kept (0 to 3650). Use 0 to keep indefinitely.",
      },
      agentArchivedThreadsRetentionDays: {
        label: "Archived conversation retention days",
        description:
          "How long archived threads with no active runs are kept (0 to 3650). Use 0 to keep indefinitely; active threads are never affected.",
      },
      logColdArchiveEnabled: {
        label: "Cold archive logs before purge",
        description:
          "When enabled, scheduled log cleanup compresses and uploads expired Audit Logs and Login Logs to private object storage before deleting them.",
      },
      logColdArchivePrefix: {
        label: "Log archive object prefix",
        description:
          "Private object storage prefix for compressed log archives (e.g. archives/logs).",
      },
      passwordRequireUppercase: {
        label: "Require an uppercase letter",
        description: "New passwords must include at least one uppercase letter.",
      },
      passwordRequireLowercase: {
        label: "Require a lowercase letter",
        description: "New passwords must include at least one lowercase letter.",
      },
      passwordRequireSymbol: {
        label: "Require a symbol",
        description: "New passwords must include at least one punctuation mark or symbol.",
      },
      passwordHistory: {
        label: "Password reuse limit",
        description:
          "Blocks this many recent passwords, including the current one. Set to 0 to disable.",
      },
      passwordExpiryDays: {
        label: "Password lifetime in days",
        description:
          "Users must change an expired password before continuing. Set to 0 to disable.",
      },
      mfaPolicy: {
        label: "Multi-factor authentication policy",
        description:
          "Off hides multi-factor authentication. Optional lets users enroll themselves. Required policies limit unenrolled users to enrollment or sign-out after sign-in.",
        options: {
          off: "Off",
          optional: "Optional",
          required_all: "Required for everyone",
          required_roles: "Required for selected roles",
        },
      },
      mfaRequiredRoles: {
        label: "Roles that require multi-factor authentication",
        description:
          "Applies when the policy is Required for selected roles. Enter role codes separated by commas.",
      },
      passwordMinLength: {
        label: "Minimum user password length",
        description:
          "Minimum characters for creating or importing users, resetting or changing passwords, and password recovery. Enter a whole number from 8 to 64.",
      },
      defaultLocale: {
        label: "Default language",
        description:
          "Used when neither a personal preference nor a supported browser language is available. Background job alerts also use this language.",
        options: {
          "zh-CN": "Simplified Chinese",
          "en-US": "English (United States)",
          "ja-JP": "Japanese",
        },
      },
      defaultTimezone: {
        label: "Default time zone",
        description:
          "Used on the first visit without a time zone preference and for times in background job alerts. Search by IANA time zone name.",
      },
      siteName: {
        label: "Site name",
        description:
          "Shown on sign-in pages, in navigation, in browser titles, and in password reset emails. Use 1–60 characters.",
      },
    },
  },
  validation,
};
