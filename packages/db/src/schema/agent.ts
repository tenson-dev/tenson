import {
  type AgentAutomationDelivery,
  agentModelApis,
  type EvaluationCase,
  type PermissionCode,
} from "@tenson/shared";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  foreignKey,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { vector } from "../custom-types/vector";
import { sysUsers } from "./auth";
import { sysDepartments } from "./departments";

export const sandboxModes = ["disabled", "remote", "container_gateway"] as const;
export const agentSandboxConfig = pgTable(
  "agent_sandbox_config",
  {
    id: integer("id").primaryKey().default(1),
    mode: text("mode", { enum: sandboxModes }).notNull(),
    endpoint: text("endpoint").notNull(),
    credentialEncrypted: text("credential_encrypted"),
    timeoutMs: integer("timeout_ms").notNull(),
    cpuLimit: doublePrecision("cpu_limit").notNull(),
    diskMb: integer("disk_mb").notNull(),
    memoryMb: integer("memory_mb").notNull(),
    maxOutputBytes: integer("max_output_bytes").notNull(),
  },
  (t) => [
    check("agent_sandbox_singleton", sql`${t.id}=1`),
    check("agent_sandbox_mode", sql`${t.mode} IN ('disabled','remote','container_gateway')`),
  ],
);

export const agentObservabilityConfig = pgTable(
  "agent_observability_config",
  {
    id: integer("id").primaryKey().default(1),
    phoenixEnabled: boolean("phoenix_enabled").notNull().default(false),
    phoenixEndpoint: text("phoenix_endpoint").notNull().default(""),
    phoenixApiKeyEncrypted: text("phoenix_api_key_encrypted"),
    langfuseEnabled: boolean("langfuse_enabled").notNull().default(false),
    langfuseBaseUrl: text("langfuse_base_url").notNull().default(""),
    langfusePublicKey: text("langfuse_public_key").notNull().default(""),
    langfuseSecretKeyEncrypted: text("langfuse_secret_key_encrypted"),
    configVersion: integer("config_version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check("agent_observability_singleton", sql`${t.id}=1`)],
);

export const agentModelConnections = pgTable("agent_model_connections", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  provider: text("provider").notNull(),
  baseUrl: text("base_url").notNull(),
  accountId: text("account_id").notNull(),
  gatewayId: text("gateway_id").notNull(),
  apiKeyEncrypted: text("api_key_encrypted"),
  accessVersion: integer("access_version").notNull().default(1),
});

export const agentModelTypes = ["llm", "embedding", "rerank", "asr"] as const;

export const agentReasoningEfforts = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type AgentReasoningEffort = (typeof agentReasoningEfforts)[number];

export const agentModels = pgTable(
  "agent_models",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => agentModelConnections.id),
    name: text("name").notNull(),
    displayName: text("display_name").notNull(),
    type: text("type", { enum: agentModelTypes }).notNull(),
    api: text("api", { enum: agentModelApis }),
    contextWindow: integer("context_window"),
    // Rates are micro-USD per million tokens, independent of provider-reported costs.
    inputPricePerMillion: integer("input_price_per_million"),
    outputPricePerMillion: integer("output_price_per_million"),
    reasoningEfforts: text("reasoning_efforts").array().$type<AgentReasoningEffort[]>(),
    supportsVision: boolean("supports_vision").notNull().default(false),
    enabled: boolean("enabled").notNull(),
  },
  (t) => [
    index("agent_models_connection_idx").on(t.connectionId),
    check("agent_models_type_check", sql`${t.type} IN ('llm', 'embedding', 'rerank', 'asr')`),
    check(
      "agent_models_api_check",
      sql`${t.api} IS NULL OR (${t.type} = 'llm' AND ${t.api} IN ('responses', 'chat-completions', 'anthropic', 'gemini'))`,
    ),
    check(
      "agent_models_window_check",
      sql`${t.contextWindow} IS NULL OR (${t.type} = 'llm' AND ${t.contextWindow} > 0)`,
    ),
    check(
      "agent_models_input_price_check",
      sql`${t.inputPricePerMillion} IS NULL OR (${t.type} IN ('llm','embedding') AND ${t.inputPricePerMillion} >= 0)`,
    ),
    check(
      "agent_models_output_price_check",
      sql`${t.outputPricePerMillion} IS NULL OR (${t.type} = 'llm' AND ${t.outputPricePerMillion} >= 0)`,
    ),
    check(
      "agent_models_reasoning_efforts_check",
      sql`${t.reasoningEfforts} IS NULL OR ${t.type} = 'llm'`,
    ),
    check("agent_models_vision_check", sql`${t.type} = 'llm' OR ${t.supportsVision} = false`),
  ],
);

export { agentModelApis };
export const agentModelAssignments = pgTable(
  "agent_model_assignments",
  {
    slot: text("slot", {
      enum: [
        "chat",
        "memory",
        "memoryEmbedding",
        "evaluation",
        "attachmentTranscription",
        "knowledgeEmbedding",
        "knowledgeRerank",
      ],
    }).primaryKey(),
    modelId: text("model_id")
      .notNull()
      .references(() => agentModels.id),
    api: text("api", { enum: agentModelApis }),
    reasoningEffort: text("reasoning_effort", { enum: agentReasoningEfforts }),
    fallbackModelIds: text("fallback_model_ids").array().notNull().default([]),
    attemptTimeoutMs: integer("attempt_timeout_ms"),
    samplePercent: integer("sample_percent"),
  },
  (t) => [
    index("agent_model_assignments_model_idx").on(t.modelId),
    check(
      "agent_model_assignments_sample_percent_check",
      sql`(${t.slot} = 'evaluation' AND ${t.samplePercent} IS NOT NULL AND ${t.samplePercent} BETWEEN 0 AND 100)
        OR (${t.slot} <> 'evaluation' AND ${t.samplePercent} IS NULL)`,
    ),
    check(
      "agent_model_assignments_api_check",
      sql`(${t.slot} IN ('memoryEmbedding', 'attachmentTranscription', 'knowledgeEmbedding', 'knowledgeRerank') AND ${t.api} IS NULL AND ${t.reasoningEffort} IS NULL)
        OR (${t.slot} IN ('chat', 'memory', 'evaluation') AND ${t.api} IS NOT NULL
          AND ${t.api} IN ('responses', 'chat-completions', 'anthropic', 'gemini'))`,
    ),
    check(
      "agent_model_assignments_fallback_check",
      sql`(${t.slot} IN ('chat', 'memory', 'evaluation') OR (cardinality(${t.fallbackModelIds}) = 0 AND ${t.attemptTimeoutMs} IS NULL))
        AND NOT (${t.modelId} = ANY(${t.fallbackModelIds}))
        AND (${t.attemptTimeoutMs} IS NULL OR ${t.attemptTimeoutMs} > 0)`,
    ),
    check(
      "agent_model_assignments_reasoning_check",
      sql`${t.reasoningEffort} IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')`,
    ),
  ],
);

export const agentDefinitionVersions = pgTable(
  "agent_definition_versions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    definitionId: bigint("definition_id", { mode: "number" })
      .notNull()
      .references((): AnyPgColumn => agentDefinitions.id),
    versionNumber: integer("version_number").notNull(),
    // Catalog entries can be retired. Historical identifiers and labels must survive deletion.
    modelName: text("model_name"),
    systemPrompt: text("system_prompt").notNull().default(""),
    modelId: text("model_id"),
    api: text("api", { enum: agentModelApis }),
    reasoningEffort: text("reasoning_effort", { enum: agentReasoningEfforts }),
    fallbackModelIds: text("fallback_model_ids").array().notNull().default([]),
    attemptTimeoutMs: integer("attempt_timeout_ms"),
    tools: text("tools").array().notNull(),
    delegateAgentSlugs: text("delegate_agent_slugs")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    maxDelegationDepth: integer("max_delegation_depth").notNull().default(2),
    maxDelegationsPerRun: integer("max_delegations_per_run").notNull().default(5),
    stopAfterWrite: boolean("stop_after_write"),
    codeModeEnabled: boolean("code_mode_enabled").notNull().default(false),
    departmentAuditSkill: boolean("department_audit_skill").notNull().default(false),

    knowledgeBaseIds: bigint("knowledge_base_ids", { mode: "number" })
      .array()
      .notNull()
      .default([]),
    skillIds: bigint("skill_ids", { mode: "number" }).array().notNull().default([]),
    mcpServerIds: bigint("mcp_server_ids", { mode: "number" }).array().notNull().default([]),
    bindingSnapshots: jsonb("binding_snapshots")
      .$type<{
        models: Record<string, string>;
        skills: Record<string, string>;
        mcpServers: Record<string, string>;
        knowledgeBases: Record<string, string>;
      }>()
      .notNull(),
    releaseNote: text("release_note").notNull().default(""),
    rolledBackFromVersion: integer("rolled_back_from_version"),
    createdBy: text("created_by").references(() => sysUsers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique("agent_version_number").on(t.definitionId, t.versionNumber),
    unique("agent_version_owner").on(t.definitionId, t.id),
    check(
      "agent_version_order",
      sql`${t.versionNumber}>0 AND (${t.rolledBackFromVersion} IS NULL OR ${t.rolledBackFromVersion} BETWEEN 1 AND ${t.versionNumber}-1)`,
    ),
    check(
      "agent_definition_versions_model",
      sql`(${t.modelId} IS NULL AND ${t.api} IS NULL AND ${t.reasoningEffort} IS NULL AND cardinality(${t.fallbackModelIds}) = 0 AND ${t.attemptTimeoutMs} IS NULL) OR (${t.modelId} IS NOT NULL AND ${t.api} IS NOT NULL AND ${t.api} IN ('responses', 'chat-completions', 'anthropic', 'gemini') AND NOT (${t.modelId} = ANY(${t.fallbackModelIds})) AND (${t.attemptTimeoutMs} IS NULL OR ${t.attemptTimeoutMs} > 0))`,
    ),
    check(
      "agent_definition_versions_delegation_depth",
      sql`${t.maxDelegationDepth} BETWEEN 1 AND 5`,
    ),
    check(
      "agent_definition_versions_delegations_per_run",
      sql`${t.maxDelegationsPerRun} BETWEEN 1 AND 20`,
    ),
  ],
);
type DefinitionDraft = Omit<
  typeof agentDefinitionVersions.$inferSelect,
  | "id"
  | "definitionId"
  | "versionNumber"
  | "releaseNote"
  | "rolledBackFromVersion"
  | "createdBy"
  | "createdAt"
>;

export const agentDefinitions = pgTable(
  "agent_definitions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("disabled"),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    publishedVersionId: bigint("published_version_id", { mode: "number" }),
    draft: jsonb("draft").$type<DefinitionDraft>(),
    allowedRoleIds: bigint("allowed_role_ids", { mode: "number" })
      .array()
      .notNull()
      .default(sql`'{}'::bigint[]`),
    createdBy: text("created_by").references(() => sysUsers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    // Threads retain their slug. Retire it permanently so a new definition cannot inherit history.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "agent_definitions_builtin",
      sql`${t.isBuiltin} = (${t.slug} = 'copilot') AND (NOT ${t.isBuiltin} OR (${t.deletedAt} IS NULL AND ${t.status} = 'active' AND cardinality(${t.allowedRoleIds}) = 0))`,
    ),
    // A pointer cannot publish another definition's version.
    foreignKey({
      name: "agent_definitions_published_fk",
      columns: [t.id, t.publishedVersionId],
      foreignColumns: [agentDefinitionVersions.definitionId, agentDefinitionVersions.id],
    }),
  ],
);

export const skillSourceKinds = [
  "upload",
  "github",
  "gitlab",
  "clawhub",
  "skillhub",
  "skills-sh",
  "url",
  "inline",
] as const;
export const agentSkills = pgTable("agent_skills", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  contentMd: text("content_md").notNull(),
  version: text("version"),
  license: text("license"),
  compatibility: text("compatibility"),
  sourceKind: text("source_kind", { enum: skillSourceKinds }).notNull(),
  sourceRef: text("source_ref"),
  bundleSha256: text("bundle_sha256").notNull(),
  hasScripts: boolean("has_scripts").notNull(),
  fileCount: integer("file_count").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  requiredPermissions: text("required_permissions").array().$type<PermissionCode[]>().notNull(),
  status: text("status", { enum: ["active", "disabled"] })
    .notNull()
    .default("disabled"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const agentSkillFiles = pgTable(
  "agent_skill_files",
  {
    skillId: bigint("skill_id", { mode: "number" })
      .notNull()
      .references(() => agentSkills.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    kind: text("kind", { enum: ["skill", "reference", "asset", "script", "other"] }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    isText: boolean("is_text").notNull(),
    sha256: text("sha256").notNull(),
    content: bytea("content").notNull(),
  },
  (t) => [primaryKey({ columns: [t.skillId, t.path] })],
);

const memoryOwner = () => ({
  tenantId: text("tenant_id").notNull().default(""),
  userId: text("user_id")
    .notNull()
    .references(() => sysUsers.id, { onDelete: "cascade" }),
  apiKeyId: text("api_key_id").notNull().default(""),
});

// The revision must survive deletion of the last Agent Memory to reject stale writes.
export const agentMemoryOwners = pgTable(
  "agent_memory_owners",
  {
    ...memoryOwner(),
    revision: bigint("revision", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId, t.apiKeyId] })],
);

export const agentMemories = pgTable(
  "agent_memories",
  {
    id: uuid("id").primaryKey(),
    ...memoryOwner(),
    kind: text("kind", { enum: ["fact", "preference"] }).notNull(),
    text: text("text").notNull(),
    importance: doublePrecision("importance").notNull().default(0.5),
    embedding: vector("embedding"),
    embeddingModel: text("embedding_model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("agent_memories_kind_check", sql`${t.kind} IN ('fact', 'preference')`),
    index("agent_memories_owner_created_idx").on(
      t.tenantId,
      t.userId,
      t.apiKeyId,
      t.createdAt.desc(),
    ),
    index("agent_memories_owner_model_idx").on(t.tenantId, t.userId, t.apiKeyId, t.embeddingModel),
  ],
);

export const agentThreads = pgTable(
  "agent_threads",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id),
    deptId: bigint("dept_id", { mode: "number" }).references(() => sysDepartments.id, {
      onDelete: "set null",
    }),
    apiKeyId: text("api_key_id"),
    title: text("title").notNull().default(""),
    runtimeMode: text("runtime_mode").notNull().default("chat"),
    status: text("status").notNull().default("active"),
    activities: jsonb("activities").notNull().default([]),
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("agent_threads_owner_idx").on(t.userId, t.agentId, t.apiKeyId, t.updatedAt),
    index("agent_threads_owner_pin_idx").on(
      t.userId,
      t.agentId,
      t.apiKeyId,
      t.archivedAt,
      t.pinnedAt.desc().nullsLast(),
      t.updatedAt.desc(),
    ),
  ],
);

function threadReference() {
  return text("thread_id").references(() => agentThreads.id, { onDelete: "cascade" });
}

export const agentAutomations = pgTable(
  "agent_automations",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    agentSlug: text("agent_slug")
      .notNull()
      .references(() => agentDefinitions.slug, { onDelete: "restrict" }),
    triggerType: text("trigger_type", { enum: ["cron", "once"] })
      .notNull()
      .default("cron"),
    runAt: timestamp("run_at", { withTimezone: true }),
    accessLevel: text("access_level", { enum: ["read_only", "confirm", "auto_write"] })
      .notNull()
      .default("confirm"),
    carryLastResult: boolean("carry_last_result").notNull().default(false),
    approvalTimeoutMinutes: integer("approval_timeout_minutes").notNull().default(1440),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    pausedReason: text("paused_reason"),
    cronExpression: text("cron_expression").notNull(),
    timezone: text("timezone").notNull(),
    prompt: text("prompt").notNull(),
    delivery: jsonb("delivery").$type<AgentAutomationDelivery>().notNull().default({}),
    status: text("status", { enum: ["enabled", "paused"] })
      .notNull()
      .default("enabled"),
    timeoutMs: integer("timeout_ms").notNull().default(300_000),
    overlapPolicy: text("overlap_policy", { enum: ["skip"] })
      .notNull()
      .default("skip"),
    lastTriggeredAt: timestamp("last_triggered_at", { withTimezone: true }),
    lastSucceededAt: timestamp("last_succeeded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_automations_user_status_idx").on(t.userId, t.status),
    index("agent_automations_agent_idx").on(t.agentSlug),
    unique("agent_automations_user_name_unique").on(t.userId, t.name),
    check(
      "agent_automations_trigger",
      sql`(${t.triggerType} = 'once' AND ${t.runAt} IS NOT NULL) OR (${t.triggerType} = 'cron' AND ${t.cronExpression} <> '')`,
    ),
    check(
      "agent_automations_access",
      sql`${t.accessLevel} IN ('read_only','confirm','auto_write')`,
    ),
    check(
      "agent_automations_approval_timeout",
      sql`${t.approvalTimeoutMinutes} BETWEEN 1 AND 10080`,
    ),
    check("agent_automations_timeout", sql`${t.timeoutMs} BETWEEN 10000 AND 1800000`),
    check("agent_automations_status", sql`${t.status} IN ('enabled','paused')`),
    check("agent_automations_overlap", sql`${t.overlapPolicy} = 'skip'`),
    check("agent_automations_prompt", sql`char_length(${t.prompt}) BETWEEN 1 AND 8000`),
  ],
);

export const agentAutomationGrants = pgTable(
  "agent_automation_grants",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    automationId: bigint("automation_id", { mode: "number" })
      .notNull()
      .references(() => agentAutomations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    riskLevel: text("risk_level", { enum: ["write", "destructive"] })
      .notNull()
      .default("write"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("agent_automation_grants_auto_tool_unique").on(t.automationId, t.toolName),
    index("agent_automation_grants_user_idx").on(t.userId, t.automationId),
    check("agent_automation_grants_risk", sql`${t.riskLevel} IN ('write','destructive')`),
  ],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    definitionVersionId: bigint("definition_version_id", { mode: "number" }).references(
      () => agentDefinitionVersions.id,
    ),
    definitionVersionNumber: integer("definition_version_number"),
    definitionId: bigint("definition_id", { mode: "number" }).references(() => agentDefinitions.id),
    agentSlug: text("agent_slug"),
    userId: text("user_id"),
    deptId: bigint("dept_id", { mode: "number" }),
    apiKeyId: text("api_key_id"),
    originThreadId: text("origin_thread_id"),
    threadTitleSnapshot: text("thread_title_snapshot"),
    authzSnapshot: jsonb("authz_snapshot"),
    runId: text("run_id").primaryKey(),
    automationId: bigint("automation_id", { mode: "number" }).references(
      () => agentAutomations.id,
      { onDelete: "set null" },
    ),
    threadId: text("thread_id").references(() => agentThreads.id, { onDelete: "set null" }),
    parentRunId: text("parent_run_id"),
    submittedMessageId: text("submitted_message_id"),
    requestFingerprint: text("request_fingerprint"),
    status: text("status").notNull(),
    traceId: text("trace_id"),
    startedAt: bigint("started_at", { mode: "number" }).notNull(),
    finishedAt: bigint("finished_at", { mode: "number" }),
    sandboxExecutions: jsonb("sandbox_executions").notNull().default([]),
    details: jsonb("details").notNull().default({}),
  },
  (t) => [
    index("agent_runs_automation_idx").on(t.automationId, t.startedAt),
    index("agent_runs_thread_idx").on(t.threadId, t.startedAt),
    index("agent_runs_parent_idx").on(t.parentRunId),
    uniqueIndex("agent_runs_submission_idx")
      .on(t.threadId, t.submittedMessageId)
      .where(sql`${t.submittedMessageId} IS NOT NULL`),
    index("agent_runs_running_idx")
      .on(t.startedAt)
      .where(sql`${t.status} = 'running'`),
    check(
      "agent_runs_submission_pair",
      sql`(${t.submittedMessageId} IS NULL) = (${t.requestFingerprint} IS NULL)`,
    ),
  ],
);

// Full transcript snapshots and namespaced middleware checkpoints share the same replace semantics.
export const agentMessages = pgTable(
  "agent_messages",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    threadId: threadReference(),
    namespace: text("namespace").notNull(),
    key: text("key").notNull(),
    revision: text("revision").notNull(),
    value: jsonb("value"),
    blobs: jsonb("blobs").$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [unique().on(t.namespace, t.key), index("agent_messages_thread_idx").on(t.threadId)],
);

export const agentInterrupts = pgTable(
  "agent_interrupts",
  {
    interruptId: text("interrupt_id").primaryKey(),
    threadId: text("thread_id").references(() => agentThreads.id, { onDelete: "set null" }),
    runId: text("run_id").notNull(),
    status: text("status", { enum: ["pending", "resolved", "cancelled"] })
      .notNull()
      .default("pending"),
    requestedAt: bigint("requested_at", { mode: "number" }).notNull(),
    resolvedAt: bigint("resolved_at", { mode: "number" }),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    response: jsonb("response"),
    kind: text("kind"),
    toolCallId: text("tool_call_id"),
    toolName: text("tool_name"),
    originalArgs: jsonb("original_args"),
    editedArgs: jsonb("edited_args"),
    decision: text("decision"),
    decisionReason: text("decision_reason"),
    approverId: text("approver_id").references(() => sysUsers.id),
    idempotencyKey: text("idempotency_key").unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_interrupts_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    index("agent_interrupts_thread_idx").on(t.threadId, t.requestedAt),
    index("agent_interrupts_run_idx").on(t.runId, t.requestedAt),
  ],
);

export interface McpToolPolicyEntry {
  name: string;
  enabled: boolean;
  riskLevel: "read" | "write";
  description?: string;
  inputSchema?: Record<string, unknown>;
  discoveredAt?: string;
}

export interface McpResourcePolicyEntry {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  enabled: boolean;
  discoveredAt?: string;
}
export interface McpPromptPolicyEntry {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
  enabled: boolean;
  discoveredAt?: string;
}

export const agentMcpServers = pgTable(
  "agent_mcp_servers",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description"),
    transport: text("transport", { enum: ["http", "sse"] }).notNull(),
    url: text("url").notNull(),
    authMode: text("auth_mode", { enum: ["none", "header", "oauth2"] })
      .notNull()
      .default("none"),
    authHeaderName: text("auth_header_name"),
    customHeaders: jsonb("custom_headers").$type<Record<string, string>>().notNull().default({}),
    oauthConfig: jsonb("oauth_config").$type<{
      clientId: string;
      authorizationUrl: string;
      tokenUrl: string;
      issuer?: string;
      authServerMetadataUrl?: string;
      scopes: string[];
    }>(),
    oauthClientSecretEncrypted: text("oauth_client_secret_encrypted"),
    resourcePolicy: jsonb("resource_policy")
      .$type<McpResourcePolicyEntry[]>()
      .notNull()
      .default([]),
    promptPolicy: jsonb("prompt_policy").$type<McpPromptPolicyEntry[]>().notNull().default([]),
    authHeadersEncrypted: text("auth_headers_encrypted"),
    authHeaderNames: text("auth_header_names")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    requiredPermissions: text("required_permissions")
      .array()
      .$type<PermissionCode[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    toolPolicy: jsonb("tool_policy").$type<McpToolPolicyEntry[]>().notNull().default([]),
    timeoutMs: integer("timeout_ms").notNull().default(10_000),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("disabled"),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastTestError: text("last_test_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("agent_mcp_servers_status_idx").on(t.status),
    check("agent_mcp_servers_auth_mode_check", sql`${t.authMode} IN ('none', 'header', 'oauth2')`),
    check("agent_mcp_servers_transport_check", sql`${t.transport} IN ('http', 'sse')`),
    check("agent_mcp_servers_status_check", sql`${t.status} IN ('active', 'disabled')`),
    check("agent_mcp_servers_timeout_ms_check", sql`${t.timeoutMs} BETWEEN 1000 AND 30000`),
  ],
);

export const agentMcpUserTokens = pgTable(
  "agent_mcp_user_tokens",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    serverId: bigint("server_id", { mode: "number" })
      .notNull()
      .references(() => agentMcpServers.id, { onDelete: "cascade" }),
    tokenPayloadEncrypted: text("token_payload_encrypted").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    scope: text("scope"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [unique().on(t.userId, t.serverId)],
);

export type AgentMcpServerRow = typeof agentMcpServers.$inferSelect;
export type NewAgentMcpServerRow = typeof agentMcpServers.$inferInsert;

export const agentEvaluations = pgTable(
  "agent_evaluations",
  {
    definitionVersionId: bigint("definition_version_id", { mode: "number" }).references(
      () => agentDefinitionVersions.id,
    ),
    definitionVersionNumber: integer("definition_version_number"),
    id: uuid("id").primaryKey().defaultRandom(),
    deliveryId: text("delivery_id").notNull().unique(),
    runId: text("run_id").notNull(),
    threadId: text("thread_id").notNull(),
    agentId: text("agent_id").notNull(),
    userId: text("user_id"),
    deptId: bigint("dept_id", { mode: "number" }),
    modelId: text("model_id"),
    modelName: text("model_name"),
    source: text("source", { enum: ["feedback", "rule", "judge"] }).notNull(),
    name: text("name").notNull(),
    subjectId: text("subject_id"),
    score: doublePrecision("score").notNull(),
    passed: boolean("passed"),
    tags: text("tags").array().notNull().default([]),
    comment: text("comment"),
    evaluatorModel: text("evaluator_model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("agent_evaluations_source_check", sql`${t.source} IN ('feedback','rule','judge')`),
    check("agent_evaluations_score_check", sql`${t.score} BETWEEN 0 AND 1`),
    index("agent_evaluations_date_idx").on(t.createdAt.desc()),
    index("agent_evaluations_agent_idx").on(t.agentId, t.createdAt.desc()),
    index("agent_evaluations_score_idx").on(t.source, t.score, t.createdAt.desc()),
    index("agent_evaluations_run_idx").on(t.runId),
    index("agent_evaluations_scope_idx").on(t.deptId, t.userId),
  ],
);

export const agentEvalDatasets = pgTable(
  "agent_eval_datasets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    agentSlug: text("agent_slug"),
    cases: jsonb("cases").$type<EvaluationCase[]>().notNull(),
    createdBy: text("created_by").references(() => sysUsers.id, { onDelete: "set null" }),
    deptId: bigint("dept_id", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("agent_eval_datasets_name_idx")
      .on(t.name)
      .where(sql`${t.deletedAt} IS NULL`),
    index("agent_eval_datasets_scope_idx").on(t.deptId, t.createdBy),
  ],
);

export const agentEvalRuns = pgTable(
  "agent_eval_runs",
  {
    definitionVersionId: bigint("definition_version_id", { mode: "number" }).references(
      () => agentDefinitionVersions.id,
    ),
    definitionVersionNumber: integer("definition_version_number"),
    isDraft: boolean("is_draft").notNull().default(false),
    baseVersionNumber: integer("base_version_number"),
    promptSnapshot: text("prompt_snapshot"),
    configSnapshot: jsonb("config_snapshot"),
    id: uuid("id").primaryKey().defaultRandom(),
    datasetId: uuid("dataset_id")
      .notNull()
      .references(() => agentEvalDatasets.id, { onDelete: "cascade" }),
    // Editing an Evaluation Dataset must not change a queued batch or its case identities.
    cases: jsonb("cases").$type<EvaluationCase[]>().notNull(),
    agentSlug: text("agent_slug").notNull(),
    modelId: text("model_id"),
    modelName: text("model_name"),
    status: text("status", { enum: ["queued", "running", "completed", "failed"] })
      .notNull()
      .default("queued"),
    totalCases: integer("total_cases").notNull().default(0),
    completedCases: integer("completed_cases").notNull().default(0),
    passedCases: integer("passed_cases").notNull().default(0),
    avgRuleScore: doublePrecision("avg_rule_score"),
    avgJudgeScore: doublePrecision("avg_judge_score"),
    errorMessage: text("error_message"),
    createdBy: text("created_by").references(() => sysUsers.id, { onDelete: "set null" }),
    deptId: bigint("dept_id", { mode: "number" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "agent_eval_runs_status_check",
      sql`${t.status} IN ('queued','running','completed','failed')`,
    ),
    index("agent_eval_runs_history_idx").on(t.datasetId, t.createdAt.desc()),
  ],
);

export const agentEvalRunItems = pgTable(
  "agent_eval_run_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    evalRunId: uuid("eval_run_id")
      .notNull()
      .references(() => agentEvalRuns.id, { onDelete: "cascade" }),
    caseId: text("case_id").notNull(),
    caseName: text("case_name").notNull(),
    prompt: text("prompt").notNull(),
    actualOutput: text("actual_output"),
    rulePassed: boolean("rule_passed"),
    ruleScore: doublePrecision("rule_score"),
    judgeScore: doublePrecision("judge_score"),
    judgeReason: text("judge_reason"),
    latencyMs: integer("latency_ms"),
    status: text("status", { enum: ["completed", "failed"] }).notNull(),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("agent_eval_run_items_status_check", sql`${t.status} IN ('completed','failed')`),
    unique().on(t.evalRunId, t.caseId),
  ],
);

function evidenceColumns() {
  return {
    runId: text("run_id")
      .notNull()
      .references(() => agentRuns.runId, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    delegationPath: text("delegation_path").array().notNull().default([]),
    agentSlug: text("agent_slug").notNull(),
    definitionVersionNumber: integer("definition_version_number").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  };
}
export const agentRunToolCalls = pgTable(
  "agent_run_tool_calls",
  {
    ...evidenceColumns(),
    toolName: text("tool_name").notNull(),
    kind: text("kind", { enum: ["builtin", "mcp", "skill", "sandbox", "delegation"] }).notNull(),
    riskLevel: text("risk_level"),
    status: text("status").notNull(),
    durationMs: integer("duration_ms").notNull(),
    fromCache: boolean("from_cache").notNull().default(false),
    interruptId: text("interrupt_id"),
    argsSummary: jsonb("args_summary"),
    argsTruncated: boolean("args_truncated").notNull().default(false),
    argsOriginalBytes: integer("args_original_bytes"),
    outputSummary: jsonb("output_summary"),
    outputTruncated: boolean("output_truncated").notNull().default(false),
    outputOriginalBytes: integer("output_original_bytes"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
  },
  (t) => [primaryKey({ columns: [t.runId, t.sequence] })],
);
export const agentRunRetrievals = pgTable(
  "agent_run_retrievals",
  {
    ...evidenceColumns(),
    knowledgeBaseId: bigint("knowledge_base_id", { mode: "number" }).notNull(),
    knowledgeBaseName: text("knowledge_base_name").notNull(),
    documentId: bigint("document_id", { mode: "number" }).notNull(),
    documentName: text("document_name").notNull(),
    sectionId: bigint("section_id", { mode: "number" }),
    headingPath: text("heading_path").array().notNull(),
    ordinal: integer("ordinal").notNull(),
    location: jsonb("location").notNull(),
    hybridScore: doublePrecision("hybrid_score").notNull(),
    rerankScore: doublePrecision("rerank_score"),
    rerankStatus: text("rerank_status").notNull(),
    excerpt: text("excerpt").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.sequence] }),
    check("agent_run_excerpt_limit", sql`char_length(${t.excerpt}) <= 500`),
  ],
);
