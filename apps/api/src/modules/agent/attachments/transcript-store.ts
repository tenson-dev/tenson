import {
  isAgentRunCancelled,
  RUN_DEADLINE_MS,
  type AttachmentInputs,
} from "@workspace/agent/server";
import {
  decryptField,
  encryptField,
  schema,
  type Database,
  type DatabaseTransaction,
  type DbSelectable,
  type FieldCryptoKeyRing,
} from "@workspace/db";
import { FILE_STATUSES, type TranscriptionProgress } from "@workspace/shared";
import { and, eq, exists, gt, gte, inArray, isNull, lt, lte, ne, not, or, sql } from "drizzle-orm";

import { REDIS_KEY_PREFIXES } from "../../../lib/redis-namespaces";
import type { ApiRuntime } from "../../../lib/runtime";
import { inChat } from "../../attachments/references";
import { lockAttachmentFiles } from "../../attachments/service";
import { transcriptionProtocol } from "../models/transcription";
import type { AudioRange } from "./audio";
import { currentAttachmentActor, visibleMessageFiles } from "./references";

const {
  agentRuns: runs,
  agentModels: models,
  agentModelConnections: connections,
  agentAttachmentTranscripts: cache,
  agentAttachmentTranscriptionTasks: tasks,
  sysFiles: files,
  sysAttachments: links,
} = schema;

export const TRANSCRIPTION_RULES_VERSION = 1;
export type TranscriptionModel = NonNullable<AttachmentInputs["transcription"]>;
export type Source = TranscriptionModel & { fileId: number; rulesVersion: number };
export type Task = typeof tasks.$inferSelect;
export type Waiter = Task["waiters"][number];
export type Dependencies = Pick<
  ApiRuntime,
  | "db"
  | "redis"
  | "fieldCryptoKeyRing"
  | "authzService"
  | "enableDemoModules"
  | "modelAccess"
  | "objectStorage"
>;

export class TranscriptionFailure extends Error {
  constructor(readonly code: NonNullable<TranscriptionProgress["code"]>) {
    super(code);
  }
}

export function sameSource(table: typeof tasks | typeof cache, source: Source) {
  return and(
    eq(table.fileId, source.fileId),
    eq(table.modelId, source.modelId),
    eq(table.name, source.name),
    eq(table.connectionId, source.connectionId),
    eq(table.connectionVersion, source.connectionVersion),
    eq(table.rulesVersion, source.rulesVersion),
  );
}

function targetCondition(source: TranscriptionModel | typeof cache) {
  return and(
    eq(models.id, source.modelId),
    eq(models.type, "asr"),
    eq(models.enabled, true),
    eq(models.name, source.name),
    eq(connections.id, source.connectionId),
    eq(connections.accessVersion, source.connectionVersion),
  );
}

export async function currentTarget(tx: DatabaseTransaction, source: TranscriptionModel) {
  const [match] = await tx
    .select({ connection: connections })
    .from(models)
    .innerJoin(connections, eq(models.connectionId, connections.id))
    .where(targetCondition(source))
    .for("share");
  if (!match || !transcriptionProtocol(match.connection.provider, source.name))
    throw new TranscriptionFailure("TARGET_CHANGED");
  return match.connection;
}

// Rebuild the Authorization Snapshot using just the credential references.
// Lock File before the task so that publication and final unlink serialize.
export async function authorizeSegment(
  tx: DatabaseTransaction,
  deps: Dependencies,
  source: Source,
  identity: Omit<Waiter, "startedAt"> & { startedAt?: number },
) {
  const { messageId, runId, threadId } = identity;
  const actor = await currentAttachmentActor(tx, deps, identity);
  if (!actor) return;
  await lockAttachmentFiles(tx, [source.fileId]);
  const visible = await visibleMessageFiles(
    tx,
    actor,
    { ...identity, enableDemoModules: deps.enableDemoModules },
    [{ messageId, attachmentIds: [source.fileId] }],
  );
  const file = visible.get(messageId)?.get(source.fileId);
  if (!file) return;
  const [run] = await tx
    .select({ runId: runs.runId, startedAt: runs.startedAt, traceId: runs.traceId })
    .from(runs)
    .where(and(eq(runs.runId, runId), eq(runs.threadId, threadId), eq(runs.status, "running")))
    .for("share");
  if (
    !run ||
    (identity.startedAt !== undefined && identity.startedAt !== run.startedAt) ||
    (await isAgentRunCancelled(deps.redis, REDIS_KEY_PREFIXES.agent, identity, run))
  )
    return;
  if (Date.now() >= run.startedAt + RUN_DEADLINE_MS)
    throw new DOMException("Run deadline reached", "TimeoutError");
  if (source.rulesVersion !== TRANSCRIPTION_RULES_VERSION)
    throw new TranscriptionFailure("TARGET_CHANGED");
  return { file, run, connection: await currentTarget(tx, source) };
}

export function unexpired(source: Source, range: AudioRange) {
  return and(
    sameSource(cache, source),
    gte(cache.startMs, range.startMs),
    lte(cache.endMs, range.endMs),
    gt(cache.expiresAt, sql`clock_timestamp()`),
  );
}

function binding(source: Source, range: AudioRange) {
  const { fileId, modelId, name, connectionId, connectionVersion, rulesVersion } = source;
  return {
    table: "agent_attachment_transcripts",
    column: "text_encrypted",
    recordId: JSON.stringify([
      fileId,
      modelId,
      name,
      connectionId,
      connectionVersion,
      rulesVersion,
      range.startMs,
      range.endMs,
    ]),
  };
}

export async function readSegments(
  tx: DatabaseTransaction,
  keyRing: FieldCryptoKeyRing,
  source: Source,
  ranges: AudioRange[],
) {
  const rows = await tx
    .select()
    .from(cache)
    .where(
      and(
        unexpired(source, { startMs: ranges[0]!.startMs, endMs: ranges.at(-1)!.endMs }),
        inArray(
          cache.startMs,
          ranges.map((range) => range.startMs),
        ),
      ),
    )
    .orderBy(cache.startMs);
  if (
    !ranges.every(
      (range, i) => rows[i]?.startMs === range.startMs && rows[i]?.endMs === range.endMs,
    )
  )
    return;
  return rows.map((row) =>
    decryptField(
      row.textEncrypted,
      { ...keyRing, allowLegacyFormats: false },
      binding(source, row),
    ),
  );
}

export async function storeSegment(
  tx: DatabaseTransaction,
  keyRing: FieldCryptoKeyRing,
  task: Task,
  range: AudioRange,
  text: string,
) {
  const { fileId, modelId, name, connectionId, connectionVersion, rulesVersion } = task;
  const textEncrypted = encryptField(text, keyRing, binding(task, range));
  await tx
    .insert(cache)
    .values({
      fileId,
      modelId,
      name,
      connectionId,
      connectionVersion,
      rulesVersion,
      ...range,
      textEncrypted,
    })
    .onConflictDoUpdate({
      target: [
        cache.fileId,
        cache.modelId,
        cache.name,
        cache.connectionId,
        cache.connectionVersion,
        cache.rulesVersion,
        cache.startMs,
        cache.endMs,
      ],
      set: { textEncrypted, expiresAt: sql`clock_timestamp() + interval '24 hours'` },
      setWhere: lte(cache.expiresAt, sql`clock_timestamp()`),
    });
}

export async function cachedRanges(db: DbSelectable, source: Source, range: AudioRange) {
  return db
    .select({ startMs: cache.startMs, endMs: cache.endMs })
    .from(cache)
    .where(unexpired(source, range));
}

export async function purgeTranscripts(db: Database) {
  const valid = exists(
    db
      .select({ id: models.id })
      .from(models)
      .innerJoin(connections, eq(models.connectionId, connections.id))
      .where(targetCondition(cache)),
  );
  const retained = exists(
    db
      .select({ id: files.id })
      .from(files)
      .innerJoin(links, eq(files.id, links.fileId))
      .where(
        and(
          inChat,
          eq(files.id, cache.fileId),
          eq(files.status, FILE_STATUSES.READY),
          isNull(files.expiresAt),
        ),
      ),
  );
  await db
    .delete(cache)
    .where(
      or(
        lte(cache.expiresAt, sql`now()`),
        lt(cache.rulesVersion, TRANSCRIPTION_RULES_VERSION),
        not(valid),
        not(retained),
      ),
    );
  // Only a crashed producer leaves a waiter behind. A new join refreshes the
  // task horizon, never the lifetime of any transcript.
  await db
    .delete(tasks)
    .where(
      or(
        and(eq(tasks.status, "failed"), lt(tasks.updatedAt, sql`now()-interval '1 minute'`)),
        and(
          ne(tasks.status, "failed"),
          lt(tasks.updatedAt, new Date(Date.now() - RUN_DEADLINE_MS)),
        ),
      ),
    );
}
