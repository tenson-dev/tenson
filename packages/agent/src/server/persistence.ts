import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { json } from "node:stream/consumers";

import {
  readInterruptBinding,
  type Interrupt,
  type ActivityRecord,
  type ModelMessage,
  type UIMessage,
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

import { ChatRejected, type AttachmentOperations, type RetryAction } from "./attachments";
import { blobStore, generationStores, sessionIndex } from "./auxiliary";
import { checkpoints, metadataStore } from "./checkpoints";
import type { SummaryCheckpoint } from "./compaction";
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
  projectHistory?: (messages: ModelMessage[]) => Promise<ModelMessage[]>;
  owner: Pick<typeof threads.$inferInsert, "userId" | "deptId" | "agentId" | "apiKeyId">;
  approvalTimeoutMinutes?: number;
  runtimeMode?: "automation";
  onApproval?: (id: string) => void;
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

function readRunTag(message: { metadata?: unknown }): string | undefined {
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== "object") return undefined;
  const tanstack = (metadata as Record<string, unknown>).tanstack;
  if (!tanstack || typeof tanstack !== "object") return undefined;
  const run = (tanstack as Record<string, unknown>).run;
  if (!run || typeof run !== "object") return undefined;
  const id = (run as Record<string, unknown>).id;
  return typeof id === "string" && id ? id : undefined;
}

export function isBlockingWriteInterrupt(row: {
  kind: string | null;
  status: string;
  decision: string | null;
}): boolean {
  if (row.kind !== "tool-approval") return false;
  if (row.status === "pending") return true;
  if (row.status === "resolved") return row.decision !== "rejected";
  return false;
}

function interruptRecord(
  row: typeof interrupts.$inferSelect,
): InterruptRecord & { expiresAt?: Date } {
  const { interruptId, threadId, runId, status, requestedAt, resolvedAt, payload, response } = row;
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
        if (changed && entry.status === "resolved") runIds.add(changed.runId);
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
          lastResolvedAt: sql<number>`max(${interrupts.resolvedAt})`.as("last_resolved_at"),
        })
        .from(interrupts)
        .where(inArray(interrupts.runId, [...runIds]))
        .groupBy(interrupts.threadId, interrupts.runId)
        .having(
          sql`bool_or(${interrupts.kind} = 'tool-approval') and bool_and(${interrupts.status} = 'resolved' and ${interrupts.resolvedAt} is not null)`,
        )
        .as("resolved_approvals");
      await tx
        .update(runs)
        .set({ status: "completed", finishedAt: sql`${resolved.lastResolvedAt}` })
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
        const [created] = await db
          .insert(interrupts)
          .values({
            ...record,
            expiresAt: tool
              ? new Date(record.requestedAt + (options.approvalTimeoutMinutes ?? 1440) * 60000)
              : undefined,
            kind: binding?.kind,
            toolName: tool?.toolName,
            toolCallId: tool?.toolCallId,
            originalArgs: tool?.originalArgs,
          })
          .onConflictDoNothing()
          .returning({ id: interrupts.interruptId });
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
  async function listBlockingWriteInterrupts(threadId: string) {
    const rows = await db
      .select({
        runId: interrupts.runId,
        toolCallId: interrupts.toolCallId,
        kind: interrupts.kind,
        status: interrupts.status,
        decision: interrupts.decision,
      })
      .from(interrupts)
      .where(
        and(
          ownedInterrupt,
          eq(interrupts.threadId, threadId),
          eq(interrupts.kind, "tool-approval"),
        ),
      );
    return rows.filter(isBlockingWriteInterrupt);
  }
  async function annotateApprovalBoundaries(response: Response, threadId: string) {
    if (!response.ok) return response;
    const blocking = await listBlockingWriteInterrupts(threadId);
    if (!blocking.length) return response;
    const toolCallIds = new Set(
      blocking.flatMap((row) => (row.toolCallId ? [row.toolCallId] : [])),
    );
    const runIds = new Set(blocking.map((row) => row.runId));
    const view = (await response.json()) as { messages: UIMessage[] };
    for (const message of view.messages) {
      if (message.role !== "assistant") continue;
      const runTag = readRunTag(message);
      const hasTool = message.parts.some(
        (part) => part.type === "tool-call" && toolCallIds.has(part.id),
      );
      if (hasTool || (runTag && runIds.has(runTag))) {
        message.metadata = { ...message.metadata, approvalBoundary: true };
      }
    }
    return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
  }
  async function planRetry(
    threadId: string,
    action: RetryAction,
    targetMessageId?: string,
    editedContent?: string,
  ): Promise<{ targetMessage: ModelMessage; parentRunId?: string }> {
    if (!(await authorize(threadId))) throw new ThreadAccessError();
    const history = await stores.messages.loadThread(threadId);
    if (!history.length) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
    let targetIdx = -1;
    if (action === "regenerate") {
      targetIdx = history.findLastIndex((message) => message.role === "user");
      if (targetIdx === -1) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
      if (targetMessageId && history[targetIdx]?.id !== targetMessageId) {
        throw new ChatRejected(409, { reasonCode: "NOT_LATEST_TURN" });
      }
    } else {
      targetIdx = history.findIndex(
        (message) => message.role === "user" && message.id === targetMessageId,
      );
      if (targetIdx === -1) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
    }
    const target = history[targetIdx]!;
    if (!target.id) throw new ChatRejected(409, { reasonCode: "MESSAGE_NOT_FOUND" });
    const removed = history.slice(targetIdx + 1);
    const removedToolCallIds = new Set<string>();
    const removedRunIds = new Set<string>();
    let firstRemovedRunId: string | undefined;
    for (const message of removed) {
      const runTag = readRunTag(message);
      if (runTag) {
        removedRunIds.add(runTag);
        firstRemovedRunId ??= runTag;
      }
      if (message.role === "assistant" && message.toolCalls) {
        for (const call of message.toolCalls) removedToolCallIds.add(call.id);
      }
      if (message.role === "tool" && message.toolCallId) {
        removedToolCallIds.add(message.toolCallId);
      }
    }
    let priorRunId: string | undefined;
    for (let index = targetIdx - 1; index >= 0; index -= 1) {
      const runTag = readRunTag(history[index]!);
      if (runTag) {
        priorRunId = runTag;
        break;
      }
    }
    const [blocking, threadRuns] = await Promise.all([
      listBlockingWriteInterrupts(threadId),
      db
        .select({ runId: schema.agentRuns.runId, startedAt: schema.agentRuns.startedAt })
        .from(schema.agentRuns)
        .where(eq(schema.agentRuns.threadId, threadId)),
    ]);
    const runStartedAt = new Map(threadRuns.map((row) => [row.runId, row.startedAt]));
    const priorStartedAt = priorRunId ? runStartedAt.get(priorRunId) : undefined;
    if (blocking.length) {
      const conflicts = blocking.some((row) => {
        if (row.toolCallId && removedToolCallIds.has(row.toolCallId)) return true;
        if (removedRunIds.has(row.runId)) return true;
        if (!priorRunId) return true;
        if (priorStartedAt !== undefined) {
          const startedAt = runStartedAt.get(row.runId);
          if (startedAt === undefined || startedAt > priorStartedAt) return true;
        }
        return false;
      });
      if (conflicts) throw new ChatRejected(409, { reasonCode: "APPROVAL_BOUNDARY_CONFLICT" });
    }
    let parentRunId = firstRemovedRunId;
    if (!parentRunId && threadRuns.length) {
      const candidate = [...threadRuns]
        .filter((row) => (priorStartedAt !== undefined ? row.startedAt > priorStartedAt : true))
        .sort((a, b) => b.startedAt - a.startedAt)[0];
      parentRunId = candidate?.runId;
    }
    const targetMessage: ModelMessage =
      action === "edit" && editedContent !== undefined
        ? { ...target, role: "user", content: editedContent }
        : target;
    return { targetMessage, parentRunId };
  }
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
