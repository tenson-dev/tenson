import { redactChatText, type AgentMeter } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import type { Usage } from "@tenson/metering";
import { transcriptionActivityType } from "@tenson/shared";
import { Worker } from "bullmq";
import { and, eq, sql } from "drizzle-orm";

import { startReconciliation } from "../../../../lib/async-utils";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  QUEUE_NAMES,
  wrapManagedWorker,
} from "../../../../lib/infra/bullmq";
import { logger } from "../../../../lib/infra/observability";
import { assertModelConnection } from "../../models/connection";
import { transcriptionTokenUsage, transcribeAudio } from "../../models/transcription";
import { audioRanges, extractAudio, withRecording, type AudioRange } from "../media/audio";
import { fileProbes } from "../probes";
import {
  authorizeSegment,
  cachedRanges,
  storeSegment,
  TranscriptionFailure,
  type Dependencies,
  type Task,
  type Waiter,
} from "./store";

const tasks = schema.agentAttachmentTranscriptionTasks;
const active = (id: string) => and(eq(tasks.id, id), eq(tasks.status, "running"));
const requested = (range: AudioRange, waiter: Waiter) =>
  range.startMs >= waiter.startMs && range.endMs <= waiter.endMs;

async function dispatch(
  deps: Dependencies,
  meter: AgentMeter,
  task: Task,
  waiter: Waiter,
  range: AudioRange,
  data: string,
  signal: AbortSignal,
) {
  const check = await deps.db.transaction(async (tx) => {
    const scope = await authorizeSegment(tx, deps, task, waiter);
    if (
      !scope ||
      !(await tx.$count(tasks, and(active(task.id), eq(tasks.revision, task.revision))))
    )
      return;
    return scope;
  });
  if (!check) return;
  const target = { ...deps.modelAccess.remote(check.connection), name: task.name };
  const hosts = deps.modelAccess.hostsFor(target);
  await assertModelConnection(target, hosts).catch(() => {
    logger.warn(
      { scope: "agent:transcription", taskId: task.id, errorCode: "TARGET_CHANGED" },
      "Transcription target check failed",
    );
    throw new TranscriptionFailure("TARGET_CHANGED");
  });
  const { userId, deptId, apiKeyId, agentId } = waiter;
  const key = task.id + "-" + range.startMs;
  const usage: Usage = {
    userId,
    deptId,
    apiKeyId,
    agentId,
    traceId: check.run.traceId ?? undefined,
    metricCode: "ai.requests",
    quantity: 1n,
    idempotencyKey: key + "-request",
    metadata: { activity: transcriptionActivityType },
  };
  signal.throwIfAborted();
  const decision = await meter.admit(usage);
  if (decision.status !== 200) throw new TranscriptionFailure("QUOTA_EXCEEDED");
  signal.throwIfAborted();
  await meter.record(usage);
  const result = await transcribeAudio(target, { mime: "audio/wav", data }, hosts, signal);
  const tokens = transcriptionTokenUsage(result.usage);
  if (tokens) await meter.record({ ...usage, ...tokens, idempotencyKey: key + "-tokens" });
  const text = redactChatText(result.text.trim());
  if (!text) throw new TranscriptionFailure("TRANSCRIPTION_FAILED");
  return text;
}

// Authorization at pickup does not survive asynchronous decoding or inference.
// A different live waiter may still need a result after the first one stopped.
async function authorizedWork(
  deps: Dependencies,
  id: string,
  ranges: AudioRange[],
  signal: AbortSignal,
  completed?: { range: AudioRange; text: string },
) {
  while (true) {
    signal.throwIfAborted();
    const [task] = await deps.db.select().from(tasks).where(active(id));
    if (!task) return;
    for (const waiter of task.waiters) {
      if (completed && !requested(completed.range, waiter)) continue;
      const work = await deps.db.transaction(async (tx) => {
        const scope = await authorizeSegment(tx, deps, task, waiter);
        if (!scope) return;
        if (completed) {
          const [pending] = await tx
            .select({ id: tasks.id })
            .from(tasks)
            .where(and(active(id), eq(tasks.revision, task.revision)))
            .for("update");
          if (pending) {
            signal.throwIfAborted();
            await storeSegment(tx, deps.fieldCryptoKeyRing, task, completed.range, completed.text);
            return { task, waiter, file: scope.file, range: completed.range };
          }
          return;
        }
        const existing = await cachedRanges(tx, task, waiter);
        const range = ranges.find(
          (r) =>
            requested(r, waiter) &&
            !existing.some((row) => row.startMs === r.startMs && row.endMs === r.endMs),
        );
        if (range) return { task, waiter, file: scope.file, range };
      });
      if (work) return work;
    }
    // A newly joined reader may need a different interval. Only retire a
    // finished task if nobody joined or left since we examined its requests.
    const unchanged = and(active(id), eq(tasks.revision, task.revision));
    if (completed) {
      if (await deps.db.$count(tasks, unchanged)) return;
    } else if ((await deps.db.delete(tasks).where(unchanged).returning({ id: tasks.id })).length)
      return;
  }
}

async function processTask(deps: Dependencies, meter: AgentMeter, id: string) {
  // A stalled or replayed BullMQ job must never repeat a paid dispatch.
  const [task] = await deps.db
    .update(tasks)
    .set({ status: "running", updatedAt: sql`now()` })
    .where(and(eq(tasks.id, id), eq(tasks.status, "queued")))
    .returning();
  if (!task) return;
  const controller = new AbortController();
  const { signal } = controller;
  const stop = startReconciliation(
    250,
    async () => {
      if (!(await deps.db.$count(tasks, active(id)))) controller.abort();
    },
    () => {
      logger.warn(
        { scope: "agent:transcription", taskId: id },
        "Could not check transcription task status",
      );
      controller.abort();
    },
  );
  try {
    const probe = (await fileProbes(deps.db, [task.fileId])).get(task.fileId);
    if (probe?.facts?.kind !== "audio") throw new TranscriptionFailure("TRANSCRIPTION_FAILED");
    const ranges = audioRanges(probe.facts);
    const first = await authorizedWork(deps, id, ranges, signal);
    if (!first) return;
    await withRecording(deps.objectStorage, first.file, signal, async (path) => {
      let work: typeof first | undefined = first;
      while (work) {
        const { range } = work;
        const data = await extractAudio(path, range, signal);
        const text = await dispatch(deps, meter, work.task, work.waiter, range, data, signal);
        if (text) await authorizedWork(deps, id, ranges, signal, { range, text });
        work = await authorizedWork(deps, id, ranges, signal);
      }
    });
  } catch (error) {
    const errorCode = error instanceof TranscriptionFailure ? error.code : "TRANSCRIPTION_FAILED";
    if (!(error instanceof TranscriptionFailure) && !signal.aborted) {
      logger.warn(
        { scope: "agent:transcription", taskId: id, errorCode },
        "Unexpected transcription failure",
      );
    }
    await deps.db
      .update(tasks)
      .set({ status: "failed", waiters: [], errorCode, updatedAt: sql`now()` })
      .where(active(id));
  } finally {
    await stop();
  }
}

export function startTranscriptionWorker(deps: Dependencies, meter: AgentMeter) {
  const queueName = QUEUE_NAMES.ATTACHMENT_TRANSCRIPTIONS;
  const worker = new Worker<{ taskId: string }>(
    queueName,
    (job) => processTask(deps, meter, job.data.taskId),
    {
      connection: createBullMQConnectionOptions(deps.redis),
      prefix: BULLMQ_KEY_PREFIX,
    },
  );
  return wrapManagedWorker(worker, { queueName, logTag: "agent:transcription" });
}
