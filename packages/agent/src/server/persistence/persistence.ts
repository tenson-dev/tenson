import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { json } from "node:stream/consumers";

import {
  readInterruptBinding,
  type Interrupt,
  type ActivityRecord,
  type ModelMessage,
} from "@tanstack/ai";
import {
  defineAIPersistence,
  type ChatPersistenceStores,
  type InterruptRecord,
  type InterruptCommitEntry,
} from "@tanstack/ai-persistence";
import { type Database, type DatabaseTransaction, type DbClient, schema } from "@tenson/db";
import type { agentFeedbackSchema } from "@tenson/shared";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { z } from "zod";

import type { AttachmentOperations } from "../attachments/attachments";
import type { SummaryCheckpoint } from "../execution/compaction";
import { ThreadBusyError } from "../execution/delivery";
import { redactChatText } from "../execution/middleware";
import { ChatRejected, ThreadAccessError } from "../execution/protocol";
import { createRetryBoundary } from "../execution/retry-boundary";
import { type authorizationSummary, createRunStore } from "../execution/runs";
import { blobStore, generationStores, sessionIndex } from "./auxiliary";
import { checkpoints, metadataStore } from "./checkpoints";
import { createLogStore } from "./log";

export { ThreadAccessError };
export { isBlockingWriteInterrupt } from "../execution/retry-boundary";

const { agentThreads: threads, agentMessages: snapshots, agentInterrupts: interrupts } = schema;
export interface BlobStorage {
  putObject: (request: {
    key: string;
    body: string | Uint8Array;
    contentType: string;
  }) => Promise<void>;
  readObject: (key: string) => Promise<Readable>;
  deleteObject: (key: string) => Promise<void>;
}
export interface StoreOptions {
  db: Database;
  redis: Redis;
  prefix: string;
  storage: BlobStorage;
  attachments?: Pick<AttachmentOperations, "release">;
  projectHistory?: (messages: ModelMessage[]) => Promise<ModelMessage[]>;
  authzSnapshot?: ReturnType<typeof authorizationSummary>;
  definitionVersion?: {
    definitionId: number;
    definitionVersionId: number;
    definitionVersionNumber: number;
  };
  owner: Pick<typeof threads.$inferInsert, "userId" | "deptId" | "agentId" | "apiKeyId">;
  approvalTimeoutMinutes?: number;
  runtimeMode?: "automation";
  onApproval?: (id: string) => void;
  traceId?: string;
  onError?: (cause: unknown) => void;
}

export function threadOwner({ userId, agentId, apiKeyId }: StoreOptions["owner"]) {
  return and(
    eq(threads.userId, userId),
    eq(threads.agentId, agentId),
    apiKeyId ? eq(threads.apiKeyId, apiKeyId) : isNull(threads.apiKeyId),
  )!;
}

// The SDK tags each assistant message with its run. Resolve both selectors on
// the same message, without reading tool blobs or accepting client trace ids.
export async function findFeedbackTarget(
  db: Database,
  owner: StoreOptions["owner"],
  {
    threadId,
    messageId,
    runId,
  }: Pick<z.output<typeof agentFeedbackSchema>, "threadId" | "messageId" | "runId">,
) {
  const runs = schema.agentRuns;
  const [target] = await db
    .select({
      runId: runs.runId,
      traceId: runs.traceId,
      spanId: sql<string | null>`${runs.details}->>'spanId'`,
    })
    .from(threads)
    .innerJoin(
      snapshots,
      and(eq(snapshots.threadId, threads.id), eq(snapshots.namespace, "transcript")),
    )
    .innerJoin(
      sql`LATERAL jsonb_array_elements(${snapshots.value}) AS message`,
      sql`message->>'role' = 'assistant'`,
    )
    .innerJoin(
      runs,
      and(
        eq(runs.threadId, threads.id),
        sql`message #>> '{metadata,tanstack,run,id}' = ${runs.runId}`,
      ),
    )
    .where(
      and(
        threadOwner(owner),
        eq(threads.id, threadId),
        runId ? eq(runs.runId, runId) : undefined,
        messageId ? sql`message->>'id' = ${messageId}` : undefined,
      ),
    )
    .limit(1);
  return target;
}

function interruptRecord(
  row: typeof interrupts.$inferSelect,
): InterruptRecord & { expiresAt?: Date } {
  const { interruptId, threadId, runId, status, requestedAt, resolvedAt, payload, response } = row;
  if (threadId === null) throw new Error("Detached interrupt cannot resume");
  return {
    interruptId,
    threadId,
    runId,
    status,
    requestedAt,
    payload,
    ...(row.expiresAt && { expiresAt: row.expiresAt }),
    ...(resolvedAt !== null && { resolvedAt }),
    ...(response !== null && { response }),
  };
}

export function createChatPersistence(options: StoreOptions) {
  const { db, owner, storage, onError } = options;
  const scope = JSON.stringify([owner.userId, owner.agentId, owner.apiKeyId]);
  const owned = (threadId: string) => and(threadOwner(owner), eq(threads.id, threadId));
  async function authorize(threadId: string) {
    const [row] = await db
      .select({ allowed: sql<boolean>`${threadOwner(owner)}` })
      .from(threads)
      .where(eq(threads.id, threadId));
    // Hydration before a first message must not allocate a thread.
    return row === undefined || row.allowed === true;
  }
  async function ensure(threadId: string, initialTitle?: string, source: DbClient = db) {
    const title = initialTitle?.trim() || "";
    const [row] = await source
      .insert(threads)
      .values({
        ...owner,
        runtimeMode: options.runtimeMode,
        id: threadId,
        ...(title ? { title } : {}),
      })
      .onConflictDoUpdate({
        target: threads.id,
        set: title
          ? {
              updatedAt: new Date(),
              title: sql`CASE WHEN ${threads.title} = '' THEN ${title} ELSE ${threads.title} END`,
            }
          : { updatedAt: new Date() },
        setWhere: threadOwner(owner),
      })
      .returning({ title: threads.title });
    if (!row) throw new ThreadAccessError();
    // The executing User's Department can change between turns on one thread.
    return {
      agentSlug: owner.agentId,
      userId: owner.userId,
      deptId: owner.deptId,
      apiKeyId: owner.apiKeyId,
      originThreadId: threadId,
      threadTitleSnapshot: redactChatText(row.title),
      authzSnapshot: options.authzSnapshot,
      automationId: options.authzSnapshot?.automationId,
    };
  }
  async function snapshot(id: string) {
    const [row] = await db
      .select({ value: snapshots.value, blobs: snapshots.blobs })
      .from(snapshots)
      .innerJoin(threads, eq(threads.id, snapshots.threadId))
      .where(and(owned(id), eq(snapshots.namespace, "transcript")));
    return row;
  }
  async function checkSubmission(threadId: string, messageId: string, fingerprint?: string) {
    const { agentRuns: runs } = schema;
    // Read the receipt and the transcript in the same MVCC snapshot. A replay
    // can race a committed reservation while its producer still holds the lock.
    const [row] = await db
      .select({
        allowed: sql<boolean>`${threadOwner(owner)}`,
        reused: sql<boolean>`EXISTS (SELECT 1 FROM jsonb_array_elements(${snapshots.value}) AS m WHERE m->>'id' = ${messageId})`,
        lastUser: sql<
          string | null
        >`(SELECT m->>'id' FROM jsonb_array_elements(${snapshots.value}) WITH ORDINALITY AS msgs(m,n) WHERE m->>'role' = 'user' ORDER BY n DESC LIMIT 1)`,
        runId: runs.runId,
        fingerprint: runs.requestFingerprint,
      })
      .from(threads)
      .leftJoin(
        snapshots,
        and(eq(snapshots.threadId, threads.id), eq(snapshots.namespace, "transcript")),
      )
      .leftJoin(runs, and(eq(runs.threadId, threads.id), eq(runs.submittedMessageId, messageId)))
      .where(eq(threads.id, threadId));
    if (!row) return false;
    if (!row.allowed) throw new ThreadAccessError();
    if (row.runId && row.lastUser === messageId && fingerprint && row.fingerprint === fingerprint)
      throw new ChatRejected(409, {
        reasonCode: "MESSAGE_ALREADY_COMMITTED",
        messageId,
        runId: row.runId,
      });
    if (row.reused || row.runId) throw new ChatRejected(409, { reasonCode: "MESSAGE_ID_CONFLICT" });
    return true;
  }
  async function appendSubmission(
    tx: DatabaseTransaction,
    threadId: string,
    message: ModelMessage,
  ) {
    // Existing tool blobs are indexed by array position. Appending to JSON in
    // the database preserves them without any object-store I/O in the transaction.
    const revision = randomUUID();
    await tx
      .insert(snapshots)
      .values({ threadId, namespace: "transcript", key: threadId, revision, value: [message] })
      .onConflictDoUpdate({
        target: [snapshots.namespace, snapshots.key],
        set: { revision, value: sql`${snapshots.value} || excluded.value` },
      });
  }
  // Cleanup must not change the outcome of either a committed write or a rollback.
  async function removeBlob(key: string) {
    try {
      await storage.deleteObject(key);
    } catch (error) {
      onError?.(error);
    }
  }
  const removeBlobs = (blobs: Record<string, string>) =>
    Promise.all(Object.values(blobs).map(removeBlob));
  const ownedInterrupt = inArray(
    interrupts.threadId,
    db.select({ id: threads.id }).from(threads).where(threadOwner(owner)),
  );
  async function list(condition: SQL, pending = false) {
    const rows = await db
      .select()
      .from(interrupts)
      .where(and(ownedInterrupt, condition, pending ? eq(interrupts.status, "pending") : undefined))
      .orderBy(interrupts.requestedAt);
    return rows.map(interruptRecord);
  }
  function terminal(tx: Pick<Database, "update">, entry: InterruptCommitEntry) {
    return tx
      .update(interrupts)
      .set({
        status: entry.status,
        resolvedAt: Date.now(),
        response: entry.status === "resolved" ? entry.response : null,
      })
      .where(
        and(
          ownedInterrupt,
          eq(interrupts.interruptId, entry.interruptId),
          eq(interrupts.status, "pending"),
        ),
      )
      .returning({ runId: interrupts.runId });
  }

  async function commitInterrupts(input: InterruptCommitEntry | readonly InterruptCommitEntry[]) {
    const single = "interruptId" in input;
    const entries = single ? [input] : input;
    await db.transaction(async (tx) => {
      const runIds = new Set<string>();
      for (const entry of entries) {
        const [changed] = await terminal(tx, entry);
        // Single receipts are idempotent. The SDK requires a stale batch to roll back in full.
        if (!changed && !single) throw new Error("Interrupt not pending");
        if (changed) runIds.add(changed.runId);
      }
      if (!runIds.size) return;

      const runs = schema.agentRuns;
      // Serialize sibling resolutions before reading the whole batch. The resumed
      // Run owns its own outcome, even when it fails or asks for another approval.
      await tx
        .select({ id: runs.runId })
        .from(runs)
        .where(and(inArray(runs.runId, [...runIds]), eq(runs.status, "interrupted")))
        .orderBy(runs.runId)
        .for("update");
      const resolved = tx
        .select({
          runId: interrupts.runId,
          threadId: interrupts.threadId,
          outcome:
            sql<string>`case when bool_or(${interrupts.status} = 'cancelled') then 'aborted' else 'completed' end`.as(
              "outcome",
            ),
          lastResolvedAt: sql<number>`max(${interrupts.resolvedAt})`.as("last_resolved_at"),
        })
        .from(interrupts)
        .where(inArray(interrupts.runId, [...runIds]))
        .groupBy(interrupts.threadId, interrupts.runId)
        .having(
          sql`bool_and(${interrupts.status} <> 'pending' and ${interrupts.resolvedAt} is not null)`,
        )
        .as("terminal_interrupts");
      await tx
        .update(runs)
        .set({ status: sql`${resolved.outcome}`, finishedAt: sql`${resolved.lastResolvedAt}` })
        .from(resolved)
        .where(
          and(
            eq(runs.threadId, resolved.threadId),
            eq(runs.runId, resolved.runId),
            eq(runs.status, "interrupted"),
          ),
        );
    });
  }

  const stores: ChatPersistenceStores = {
    metadata: metadataStore(db, scope),
    messages: {
      async loadThread(id) {
        const row = await snapshot(id);
        if (!row) return [];
        const messages = row.value as ModelMessage[];
        await Promise.all(
          Object.entries(row.blobs).map(async ([index, key]) => {
            messages[Number(index)] = (await json(await storage.readObject(key))) as ModelMessage;
          }),
        );
        // Project before both SDK reconstruction and follow-up inference. An
        // authorized thread can contain tool results that are no longer visible.
        return options.projectHistory ? options.projectHistory(messages) : messages;
      },
      async saveThread(id, messages) {
        await ensure(id);
        const old = await snapshot(id);
        const blobs: Record<string, string> = {};
        const value = [...messages];
        try {
          for (const [index, message] of messages.entries()) {
            if (message.role !== "tool") continue;
            const body = JSON.stringify(message);
            const bytes = Buffer.byteLength(body);
            if (bytes <= 64 * 1024) continue;
            const key = `agent/results/${randomUUID()}.json`;
            await storage.putObject({ key, body, contentType: "application/json" });
            blobs[index] = key;
            value[index] = {
              role: "tool",
              toolCallId: message.toolCallId,
              content: `[${bytes} bytes]`,
            };
          }
          const set = { value, blobs, revision: randomUUID() };
          const save = (source: DbClient) =>
            source
              .insert(snapshots)
              .values({ namespace: "transcript", threadId: id, key: id, ...set })
              .onConflictDoUpdate({ target: [snapshots.namespace, snapshots.key], set });
          const retained = new Set(value.map((message) => message.id));
          const removed = (old?.value as ModelMessage[] | undefined)?.flatMap((message) =>
            message.role === "user" &&
            message.metadata?.attachments &&
            message.id &&
            !retained.has(message.id)
              ? [message.id]
              : [],
          );
          const attachments = options.attachments;
          if (removed?.length && attachments) {
            await db.transaction(async (tx) => {
              await attachments.release(tx, id, removed);
              await save(tx);
            });
          } else await save(db);
        } catch (error) {
          await removeBlobs(blobs);
          throw error;
        }
        if (old) await removeBlobs(old.blobs);
      },
    },
    activities: {
      async loadActivities(id) {
        const [row] = await db
          .select({ activities: threads.activities })
          .from(threads)
          .where(owned(id));
        return (row?.activities ?? []) as ActivityRecord[];
      },
      async saveActivities(id, activities) {
        await ensure(id);
        await db.update(threads).set({ activities }).where(owned(id));
      },
    },
    runs: createRunStore(options, ensure, threadOwner(owner)),
    interrupts: {
      async create(record) {
        await ensure(record.threadId);
        const binding = readInterruptBinding(record.payload as Interrupt);
        const tool = binding?.kind === "tool-approval" ? binding : undefined;
        const toolCallId = binding?.kind === "generic" ? binding.key : binding?.toolCallId;
        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(interrupts)
            .values({
              ...record,
              expiresAt: tool
                ? new Date(record.requestedAt + (options.approvalTimeoutMinutes ?? 1440) * 60000)
                : undefined,
              kind: binding?.kind,
              toolName: tool?.toolName,
              toolCallId,
              originalArgs: tool?.originalArgs,
            })
            .onConflictDoNothing()
            .returning({ id: interrupts.interruptId });
          if (row && toolCallId) {
            // The SDK allocates the interrupt ID after the tool phase. Child chats may reuse the same call ID.
            const calls = schema.agentRunToolCalls;
            await tx
              .update(calls)
              .set({ interruptId: row.id })
              .where(
                and(
                  eq(calls.runId, record.runId),
                  eq(calls.toolCallId, toolCallId),
                  sql`cardinality(${calls.delegationPath}) = 0`,
                  isNull(calls.interruptId),
                ),
              );
          }
          return row;
        });
        if (created && tool) options.onApproval?.(created.id);
      },
      async get(id) {
        return (await list(eq(interrupts.interruptId, id)))[0] ?? null;
      },
      resolve: (interruptId, response) =>
        commitInterrupts({ interruptId, response, status: "resolved" }),
      async cancel(interruptId) {
        await terminal(db, { interruptId, status: "cancelled" });
      },
      commitBatch: commitInterrupts,
      list: (id) => list(eq(interrupts.threadId, id)),
      listPending: (id) => list(eq(interrupts.threadId, id), true),
      listByRun: (id) => list(eq(interrupts.runId, id)),
      listPendingByRun: (id) => list(eq(interrupts.runId, id), true),
    },
  };
  const persistence = defineAIPersistence({
    stores: {
      ...stores,
      ...generationStores(db, scope),
      sessions: sessionIndex(db, scope),
      log: createLogStore(db, scope, onError),
      blobs: blobStore(db, scope, storage, removeBlob),
    },
  });
  const { annotateApprovalBoundaries, planRetry } = createRetryBoundary({
    db,
    ownedInterrupt,
    authorize,
    loadThread: stores.messages.loadThread,
  });
  return {
    persistence,
    summaries: (threadId: string) => checkpoints<SummaryCheckpoint>(db, scope, "summary", threadId),
    authorize,
    ensure,
    checkSubmission,
    appendSubmission,
    planRetry,
    annotateApprovalBoundaries,
    async deleteThread(id: string) {
      const deleted = await db.transaction(async (tx) => {
        const [thread] = await tx
          .select({ id: threads.id })
          .from(threads)
          .where(owned(id))
          .for("update");
        if (!thread) return;
        const result = await purgeLockedThreads(tx, [id], options.attachments?.release);
        if (!result.deleted) throw new ThreadBusyError();
        return result.blobKeys;
      });
      if (!deleted) return false;
      await Promise.all(deleted.map(removeBlob));
      return true;
    },
  };
}

// Callers lock the thread rows first. Use a new statement snapshot after locking:
// a Run may have committed between archive selection and the lock acquisition.
// Object storage must be touched after commit, when the references are durably gone.
export async function purgeLockedThreads(
  tx: DatabaseTransaction,
  lockedIds: string[],
  release?: AttachmentOperations["release"],
) {
  const runs = schema.agentRuns;
  const active = await tx
    .select({ id: runs.threadId })
    .from(runs)
    .where(
      and(inArray(runs.threadId, lockedIds), inArray(runs.status, ["running", "interrupted"])),
    );
  const busy = new Set(active.map((row) => row.id));
  const ids = lockedIds.filter((id) => !busy.has(id));
  if (!ids.length) return { deleted: 0, blobKeys: [] };
  const rows = await tx
    .select({ blobs: snapshots.blobs })
    .from(snapshots)
    .where(inArray(snapshots.threadId, ids));
  if (release) for (const id of ids) await release(tx, id);
  await tx.delete(threads).where(inArray(threads.id, ids));
  return { deleted: ids.length, blobKeys: rows.flatMap((row) => Object.values(row.blobs)) };
}
