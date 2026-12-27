import { type Database, type DatabaseTransaction, schema } from "@tenson/db";
import {
  FILE_STATUSES,
  agentAudioContainer,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  hasPermissions,
} from "@tenson/shared";
import { Worker } from "bullmq";
import { and, eq, gt, lt, or, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { startReconciliation, withTimeout } from "../../../lib/async-utils";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createBullMQQueue,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/infra/bullmq";
import { logger } from "../../../lib/infra/observability";
import type { AuthzService } from "../../authz/service";
import type { SettingsReader } from "../../settings/reader";
import type { ObjectStorageClient } from "../../storage";
import { readMedia } from "../../storage/transport/content";
import { loadAgentMediaPolicy } from "../policy/settings";
import { agentDraftFilter } from "./draft";
import { inspectRecording, withRecording } from "./media/audio";
import { inspectImage } from "./media/images";
import { readPdfPages } from "./media/pdf";
import { PROBE_VERSION, type Probe } from "./probes";
import { readableChatFiles } from "./readability";
import { attachmentPrincipal, currentAttachmentActor } from "./references";
import { requireAttachmentThread } from "./service";

const { sysFiles: files, agentAttachmentProbes: probes, agentAttachmentDrafts: drafts } = schema;
type ProbeJob = Pick<Probe, "fileId" | "version">;
interface Dependencies {
  db: Database;
  authzService: AuthzService;
  storage: ObjectStorageClient;
  settings?: SettingsReader;
  enableDemoModules: boolean;
}

const eligible = and(
  eq(probes.version, PROBE_VERSION),
  or(
    eq(probes.status, "pending"),
    and(eq(probes.status, "running"), lt(probes.updatedAt, sql`now() - interval '1 minute'`)),
  ),
);

async function authorizedOriginal(
  tx: DatabaseTransaction,
  deps: Dependencies,
  { requester, fileId }: Probe,
) {
  const { enableDemoModules } = deps;
  let access;
  if (requester) {
    const actor = await currentAttachmentActor(tx, deps, requester);
    if (!actor) return;
    // An uncommitted target UUID can be claimed by another credential
    // between the selection, Worker dispatch and the final write.
    await requireAttachmentThread(tx, actor, {
      ...requester,
      apiKeyId: requester.apiKeyId ?? null,
    });
    access = readableChatFiles(tx, actor, { ...requester, enableDemoModules }, [fileId]);
  } else {
    const [draft] = await tx
      .select({ scope: drafts, userId: files.createdBy })
      .from(drafts)
      .innerJoin(files, eq(files.id, drafts.fileId))
      .where(eq(drafts.fileId, fileId));
    if (!draft) return;
    const actor = await attachmentPrincipal(tx, deps, {
      userId: draft.userId,
      apiKeyId: draft.scope.apiKeyId ?? undefined,
    });
    if (
      !actor ||
      !hasPermissions(actor.permissions, actor.isSuperAdmin, AGENT_ATTACHMENT_UPLOAD_PERMISSIONS)
    )
      return;
    await requireAttachmentThread(tx, actor, draft.scope);
    access = and(
      agentDraftFilter(tx, actor, draft.scope),
      gt(files.expiresAt, sql`clock_timestamp()`),
    );
  }
  const [file] = await tx
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.status, FILE_STATUSES.READY), access))
    .for("share");
  return file;
}

async function inspect(deps: Dependencies, job: ProbeJob) {
  if (job.version !== PROBE_VERSION) return;
  const { db, storage } = deps;
  const target = and(eq(probes.fileId, job.fileId), eq(probes.version, job.version));
  const [claimed] = await db
    .update(probes)
    .set({ status: "running", attempt: sql`${probes.attempt}+1`, updatedAt: sql`now()` })
    .where(and(target, eligible))
    .returning();
  if (!claimed) return;
  // A stalled attempt can finish after another Worker has reclaimed it.
  const active = and(target, eq(probes.status, "running"), eq(probes.attempt, claimed.attempt));
  const finished = { requester: null, updatedAt: sql`now()` };
  const failed = { ...finished, status: "failed", reasonCode: "PROBE_FAILED" } as const;
  try {
    const file = await db.transaction((tx) => authorizedOriginal(tx, deps, claimed));
    if (!file) {
      await db.update(probes).set(failed).where(active);
      return;
    }
    const mediaPolicy = deps.settings ? await loadAgentMediaPolicy(deps.settings) : undefined;
    const result = await withTimeout(30_000, async (signal) => {
      if (agentAudioContainer(file.mimeType))
        return withRecording(storage, file, signal, (path) =>
          inspectRecording(path, file.mimeType, signal, mediaPolicy?.maxAudioSeconds),
        );
      const bytes = await readMedia(storage, file, signal);
      return file.mimeType === "application/pdf"
        ? readPdfPages(bytes, signal, undefined, undefined, mediaPolicy?.maxPdfPages)
        : inspectImage(bytes);
    });
    await db.transaction(async (tx) => {
      const visible = await authorizedOriginal(tx, deps, claimed);
      await tx
        .update(probes)
        .set(
          !visible
            ? failed
            : typeof result === "string"
              ? { ...finished, status: "rejected", reasonCode: result }
              : { ...finished, status: "passed", facts: result },
        )
        .where(active);
    });
  } catch {
    logger.warn(
      {
        scope: "agent:probe",
        fileId: job.fileId,
        attempt: claimed.attempt,
        reasonCode: failed.reasonCode,
      },
      "Attachment inspection failed",
    );
    // An I/O outage is retryable by the requester. Do not persist provider
    // or decoder diagnostics in the job, which is visible to operators.
    await db.update(probes).set(failed).where(active);
  }
}

export function startAttachmentProbeWorker(
  deps: Dependencies & { redis: Redis; queueRegistry: QueueRegistry },
) {
  const queueName = QUEUE_NAMES.ATTACHMENT_PROBES;
  const queue = createBullMQQueue<ProbeJob>(deps.redis, queueName, {
    queueRegistry: deps.queueRegistry,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  const worker = new Worker<ProbeJob>(queueName, (job) => inspect(deps, job.data), {
    connection: createBullMQConnectionOptions(deps.redis),
    prefix: BULLMQ_KEY_PREFIX,
  });
  const handle = wrapManagedWorker(worker, { queueName, logTag: "agent:probe" });
  let cursor = 0;
  const stop = startReconciliation(
    1000,
    async () => {
      const batch = await deps.db
        .select({ fileId: probes.fileId, version: probes.version })
        .from(probes)
        .where(and(eligible, gt(probes.fileId, cursor)))
        .orderBy(probes.fileId)
        .limit(100);
      if (batch.length)
        await queue.addBulk(
          batch.map((data) => ({
            name: "inspect",
            data,
            opts: { jobId: `probe-${data.fileId}-${data.version}` },
          })),
        );
      cursor = batch.length === 100 ? batch.at(-1)!.fileId : 0;
    },
    () => logger.error({ scope: "agent:probe" }, "Could not dispatch attachment inspections"),
  );
  return {
    waitUntilReady: handle.waitUntilReady,
    async close() {
      await stop();
      await handle.close();
    },
  };
}
