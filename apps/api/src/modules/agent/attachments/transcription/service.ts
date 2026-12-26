import { setTimeout as delay } from "node:timers/promises";

import type { AttachmentContext } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import type { TranscriptionProgress } from "@tenson/shared";
import { and, eq, ne, sql } from "drizzle-orm";

import {
  createManagedQueueHandle,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../../../../lib/infra/bullmq";
import type { SettingsReader } from "../../../settings/reader";
import { createAgentMeter } from "../../observability/meter";
import type { AudioRange } from "../media/audio";
import {
  authorizeSegment,
  cachedRanges,
  readSegments,
  sameSource,
  TRANSCRIPTION_RULES_VERSION,
  TranscriptionFailure,
  type Dependencies,
  type Waiter,
} from "./store";
import { startTranscriptionWorker } from "./worker";

const tasks = schema.agentAttachmentTranscriptionTasks;
const changed = { revision: sql`${tasks.revision}+1`, updatedAt: sql`now()` };

export function createTranscription(
  deps: Dependencies & {
    queueRegistry: QueueRegistry;
    metering: Parameters<typeof createAgentMeter>[0]["metering"];
    settings?: SettingsReader;
  },
) {
  const { db } = deps;
  const queue = createManagedQueueHandle<{ taskId: string }>(
    deps.redis,
    QUEUE_NAMES.ATTACHMENT_TRANSCRIPTIONS,
    {
      queueRegistry: deps.queueRegistry,
      defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
    },
  );
  let worker: ReturnType<typeof startTranscriptionWorker> | undefined;
  async function leave(taskId: string, waiter: Waiter) {
    await db.transaction(async (tx) => {
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
      if (!task || task.status === "failed") return;
      const waiters = task.waiters.filter(
        (w) => w.runId !== waiter.runId || w.startedAt !== waiter.startedAt,
      );
      if (!waiters.length) await tx.delete(tasks).where(eq(tasks.id, taskId));
      else
        await tx
          .update(tasks)
          .set({ ...changed, waiters })
          .where(eq(tasks.id, taskId));
    });
  }

  async function read(
    input: AttachmentContext & { messageId: string; fileIndex: number },
    fileId: number,
    ranges: AudioRange[],
    signal: AbortSignal,
  ) {
    const { auth, inputs, threadId, messageId, agentId, fileIndex } = input;
    const { userId, apiKeyId, sessionId, deptId, agentRun } = auth;
    if (!inputs?.transcription || !agentRun) throw new TranscriptionFailure("TARGET_CHANGED");
    const source = { ...inputs.transcription, fileId, rulesVersion: TRANSCRIPTION_RULES_VERSION };
    const identity = {
      userId,
      apiKeyId,
      sessionId,
      deptId,
      agentId,
      threadId,
      messageId,
      runId: agentRun.runId,
      startMs: ranges[0]!.startMs,
      endMs: ranges.at(-1)!.endMs,
    };
    const total = ranges.length;
    let stage: TranscriptionProgress["stage"] = "queued",
      completed = 0,
      lastSent = 0;
    function emit(next: TranscriptionProgress["stage"], code?: TranscriptionProgress["code"]) {
      stage = next;
      lastSent = Date.now();
      input.onTranscription?.(messageId, {
        stage,
        fileIndex,
        completed,
        total,
        ...(code && { code }),
      });
    }
    let registration: { id: string; waiter: Waiter } | undefined;
    try {
      signal.throwIfAborted();
      const first = await db.transaction(async (tx) => {
        const scope = await authorizeSegment(tx, deps, source, identity);
        if (!scope) throw new TranscriptionFailure("ACCESS_REVOKED");
        const hit = await readSegments(tx, deps.fieldCryptoKeyRing, source, ranges);
        if (hit) return { hit };
        const waiter = { ...identity, startedAt: scope.run.startedAt };
        // The File lock serializes first join, last unlink and publication.
        // The revision prevents a finishing Worker from dropping a later join.
        const [active] = await tx
          .select()
          .from(tasks)
          .where(and(sameSource(tasks, source), ne(tasks.status, "failed")))
          .for("update");
        if (active) {
          await tx
            .update(tasks)
            .set({ ...changed, waiters: [...active.waiters, waiter] })
            .where(eq(tasks.id, active.id));
          return { id: active.id, waiter };
        }
        const [created] = await tx
          .insert(tasks)
          .values({ ...source, waiters: [waiter] })
          .returning({ id: tasks.id });
        return { id: created!.id, waiter };
      });
      if (first.hit) return first.hit;
      registration = first;
      const { id, waiter } = first;
      emit("queued");
      await queue.getQueue().add("transcribe", { taskId: id }, { jobId: id });
      let started = false;
      while (true) {
        signal.throwIfAborted();
        const [task] = await db
          .select({ status: tasks.status, error: tasks.errorCode })
          .from(tasks)
          .where(eq(tasks.id, id));
        if (task?.error) throw new TranscriptionFailure(task.error);
        if (!started && task?.status !== "queued") {
          started = true;
          emit("running");
        }
        // Progress polling reads coordinates only, never keys or ciphertext.
        const available = await cachedRanges(db, source, identity);
        const count = ranges.filter((range) =>
          available.some((row) => row.startMs === range.startMs && row.endMs === range.endMs),
        ).length;
        while (completed < count) {
          completed++;
          emit("running");
        }
        if (count === total || !task) {
          const result = await db.transaction(async (tx) => {
            if (!(await authorizeSegment(tx, deps, source, waiter)))
              throw new TranscriptionFailure("ACCESS_REVOKED");
            signal.throwIfAborted();
            return readSegments(tx, deps.fieldCryptoKeyRing, source, ranges);
          });
          if (!result) throw new TranscriptionFailure("TRANSCRIPTION_FAILED");
          signal.throwIfAborted();
          emit("completed");
          return result;
        }
        if (Date.now() - lastSent >= 15_000) emit(stage);
        await delay(150, undefined, { signal });
      }
    } catch (error) {
      const cause: unknown = signal.aborted ? signal.reason : error;
      if (cause instanceof Error && cause.name === "TimeoutError") emit("timeout");
      else if (signal.aborted) emit("cancelled");
      else
        emit("failed", error instanceof TranscriptionFailure ? error.code : "TRANSCRIPTION_FAILED");
      signal.throwIfAborted();
      throw new Error("Recording transcription failed");
    } finally {
      if (registration) await leave(registration.id, registration.waiter);
    }
  }
  return {
    read,
    startWorker() {
      return (worker ??= startTranscriptionWorker(deps, createAgentMeter(deps)));
    },
    async close() {
      await worker?.close();
      await queue.close();
    },
  };
}
