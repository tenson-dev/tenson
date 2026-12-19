import type { AttachmentFacts, InvalidAttachment, TranscriptionProgress } from "@workspace/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { sysFiles } from "./files";

export const agentAttachmentProbes = pgTable(
  "agent_attachment_probes",
  {
    fileId: bigint("file_id", { mode: "number" })
      .notNull()
      .references(() => sysFiles.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: text("status", { enum: ["pending", "running", "passed", "rejected", "failed"] })
      .notNull()
      .default("pending"),
    reasonCode:
      text("reason_code").$type<
        Extract<
          InvalidAttachment["code"],
          | "INVALID_IMAGE"
          | "PIXEL_LIMIT"
          | "PROBE_FAILED"
          | "INVALID_DOCUMENT"
          | "PAGE_LIMIT"
          | "CHARACTER_LIMIT"
          | "INVALID_MEDIA"
          | "DURATION_LIMIT"
          | "NO_AUDIO_TRACK"
        >
      >(),
    facts: jsonb("facts").$type<AttachmentFacts>(),
    // A pending selection has no reference yet. Retain only the requester's scope
    // for the two authorization checks, never put credentials in the queue.
    requester: jsonb("requester").$type<{
      userId: string;
      apiKeyId?: string;
      sessionId?: string;
      agentId: string;
      threadId: string;
    }>(),
    attempt: integer("attempt").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.fileId, t.version], name: "agent_attachment_probes_pk" }),
    index("agent_attachment_probes_queue_idx")
      .on(t.version, t.fileId)
      .where(sql`${t.status} in ('pending','running')`),
    check(
      "agent_attachment_probes_status_chk",
      sql`${t.status} in ('pending','running','passed','rejected','failed')`,
    ),
    check(
      "agent_attachment_probes_facts_chk",
      sql`(${t.status} = 'passed') = (${t.facts} is not null)`,
    ),
  ],
);

export const agentAttachmentDerivatives = pgTable(
  "agent_attachment_derivatives",
  {
    fileId: bigint("file_id", { mode: "number" })
      .notNull()
      .references(() => sysFiles.id, { onDelete: "restrict" }),
    purpose: text("purpose", { enum: ["thumbnail", "model"] }).notNull(),
    // Whole-image derivatives use zero. PDF page numbers are one-based.
    pageNumber: integer("page_number").notNull().default(0),
    version: integer("version").notNull(),
    generation: uuid("generation").defaultRandom().notNull().unique(),
    objectKey: text("object_key").unique(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    status: text("status", { enum: ["generating", "writing", "ready", "pending_cleanup"] })
      .notNull()
      .default("generating"),
    writeUntil: timestamp("write_until", { withTimezone: true }),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({
      columns: [t.fileId, t.purpose, t.version, t.pageNumber],
      name: "agent_attachment_derivatives_pk",
    }),
    check(
      "agent_attachment_derivatives_page_chk",
      sql`${t.pageNumber}=0 or (${t.purpose}='model' and ${t.pageNumber}>0)`,
    ),
    index("agent_attachment_derivatives_cleanup_idx").on(t.status, t.writeUntil),
    check("agent_attachment_derivatives_purpose_chk", sql`${t.purpose} in ('thumbnail','model')`),
    check(
      "agent_attachment_derivatives_status_chk",
      sql`${t.status} in ('generating','writing','ready','pending_cleanup')`,
    ),
    check(
      "agent_attachment_derivatives_reservation_chk",
      sql`(${t.objectKey} is null and ${t.sizeBytes}=0 and ${t.status} in ('generating','pending_cleanup')) or (${t.objectKey} is not null and ${t.sizeBytes}>0 and ${t.status}<>'generating')`,
    ),
    check(
      "agent_attachment_derivatives_deadline_chk",
      sql`${t.status} not in ('generating','writing') or ${t.writeUntil} is not null`,
    ),
  ],
);

// These identifiers describe where a remote copy was created. Neither an
// original File nor a Model Connection must wait for its removal.
export const agentAttachmentProviderHandles = pgTable(
  "agent_attachment_provider_handles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fileId: bigint("file_id", { mode: "number" }).notNull(),
    connectionId: text("connection_id").notNull(),
    connectionVersion: integer("connection_version").notNull(),
    provider: text("provider", { enum: ["openai"] }).notNull(),
    remoteId: text("remote_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    status: text("status", {
      enum: ["uploading", "ready", "pending_cleanup", "unconfirmed"],
    }).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
  },
  (t) => [
    uniqueIndex("agent_provider_handles_active_idx")
      .on(t.connectionId, t.connectionVersion, t.fileId)
      .where(sql`${t.status} in ('uploading', 'ready')`),
    index("agent_provider_handles_cleanup_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.status} <> 'unconfirmed'`),
    index("agent_provider_handles_file_idx")
      .on(t.fileId)
      .where(sql`${t.status} in ('uploading', 'ready')`),
    check(
      "agent_provider_handles_status_chk",
      sql`${t.status} in ('uploading','ready','pending_cleanup','unconfirmed')`,
    ),
    check(
      "agent_provider_handles_ready_chk",
      sql`${t.status} <> 'ready' or (${t.remoteId} is not null and ${t.expiresAt} is not null)`,
    ),
  ],
);

// A Model Connection can be removed during a run. Keep its identity, never a
// foreign key or the credential. A reassignment alone leaves this key intact.
function transcriptionSource() {
  return {
    fileId: bigint("file_id", { mode: "number" })
      .notNull()
      .references(() => sysFiles.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    name: text("model_name").notNull(),
    connectionId: text("connection_id").notNull(),
    connectionVersion: integer("connection_version").notNull(),
    rulesVersion: integer("rules_version").notNull(),
  };
}

export const agentAttachmentTranscripts = pgTable(
  "agent_attachment_transcripts",
  {
    ...transcriptionSource(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    textEncrypted: text("text_encrypted").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp() + interval '24 hours'`),
  },
  (t) => [
    primaryKey({
      name: "agent_attachment_transcripts_pk",
      columns: [
        t.fileId,
        t.modelId,
        t.name,
        t.connectionId,
        t.connectionVersion,
        t.rulesVersion,
        t.startMs,
        t.endMs,
      ],
    }),
    index("agent_attachment_transcripts_expiry_idx").on(t.expiresAt),
    check(
      "agent_attachment_transcripts_range_chk",
      sql`${t.startMs} >= 0 and ${t.endMs} > ${t.startMs} and ${t.endMs} - ${t.startMs} <= 60000`,
    ),
  ],
);

export const agentAttachmentTranscriptionTasks = pgTable(
  "agent_attachment_transcription_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...transcriptionSource(),
    status: text("status", { enum: ["queued", "running", "failed"] })
      .notNull()
      .default("queued"),
    errorCode: text("error_code").$type<NonNullable<TranscriptionProgress["code"]>>(),
    // Share work across overlapping reads. Each requester still requires a
    // live Run and its own authorization before its segments can be read.
    waiters: jsonb("waiters").notNull().$type<
      {
        runId: string;
        startedAt: number;
        threadId: string;
        messageId: string;
        userId: string;
        sessionId?: string;
        apiKeyId?: string;
        deptId: number | null;
        agentId: string;
        startMs: number;
        endMs: number;
      }[]
    >(),
    revision: integer("revision").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_attachment_transcription_active_idx")
      .on(t.fileId, t.modelId, t.name, t.connectionId, t.connectionVersion, t.rulesVersion)
      .where(sql`${t.status}<>'failed'`),
    index("agent_attachment_transcription_tasks_updated_idx").on(t.updatedAt),
    check(
      "agent_attachment_transcription_tasks_state_chk",
      sql`${t.status} in ('queued','running','failed') and (${t.status}='failed')=(${t.errorCode} is not null)`,
    ),
  ],
);
