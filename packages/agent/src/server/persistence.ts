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
import { type Database, type DatabaseTransaction, type DbClient, schema } from "@workspace/db";
import type { agentFeedbackSchema } from "@workspace/shared";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { z } from "zod";

import { ChatRejected, type AttachmentOperations } from "./attachments";
import { blobStore, generationStores, sessionIndex } from "./auxiliary";
import { metadataStore } from "./checkpoints";
import { createLogStore } from "./log";
import { createRunStore } from "./runs";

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
  owner: Pick<typeof threads.$inferInsert, "userId" | "deptId" | "agentId" | "apiKeyId">;
  traceId?: string;
  onError?: (cause: unknown) => void;
}
export class ThreadAccessError extends Error {}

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

function interruptRecord(row: typeof interrupts.$inferSelect): InterruptRecord {
  const { interruptId, threadId, runId, status, requestedAt, resolvedAt, payload, response } = row;
  return {
    interruptId,
    threadId,
    runId,
    status,
    requestedAt,
    payload,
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
      .values({ ...owner, id: threadId, ...(title ? { title } : {}) })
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
      .returning({ id: threads.id });
    if (!row) throw new ThreadAccessError();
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
      .returning({ id: interrupts.interruptId });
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
        return messages;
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
        await db
          .insert(interrupts)
          .values({
            ...record,
            kind: binding?.kind,
            toolName: tool?.toolName,
            toolCallId: tool?.toolCallId,
            originalArgs: tool?.originalArgs,
          })
          .onConflictDoNothing();
      },
      async get(id) {
        return (await list(eq(interrupts.interruptId, id)))[0] ?? null;
      },
      async resolve(interruptId, response) {
        await terminal(db, { interruptId, response, status: "resolved" });
      },
      async cancel(interruptId) {
        await terminal(db, { interruptId, status: "cancelled" });
      },
      async commitBatch(entries) {
        await db.transaction(async (tx) => {
          for (const entry of entries)
            if (!(await terminal(tx, entry)).length) throw new Error("Interrupt not pending");
        });
      },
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
  return {
    persistence,
    authorize,
    ensure,
    checkSubmission,
    appendSubmission,
    async deleteThread(id: string) {
      const old = await snapshot(id);
      const rows = await db.transaction(async (tx) => {
        const [thread] = await tx
          .select({ id: threads.id })
          .from(threads)
          .where(owned(id))
          .for("update");
        if (!thread) return [];
        await options.attachments?.release(tx, id);
        return tx.delete(threads).where(owned(id)).returning({ id: threads.id });
      });
      if (rows.length && old) await removeBlobs(old.blobs);
      return rows.length > 0;
    },
  };
}
