import { setTimeout as delay } from "node:timers/promises";

import type { AttachmentContext, AttachmentInputs } from "@workspace/agent/server";
import { type DatabaseTransaction, schema } from "@workspace/db";
import { and, eq, gt, inArray, sql } from "drizzle-orm";

import type { ApiRuntime } from "../../../lib/runtime";
import { readMedia } from "../../storage/content";
import { EXPIRES_AFTER_SECONDS, missingFile, openAiFiles, rejectedUpload } from "../models/files";
import {
  cleanupProviderFiles,
  settleProviderFile,
  unconfirmedProviderFile,
} from "./provider-cleanup";
import { visibleMessageFiles, withSigningAccess } from "./references";

const {
  agentAttachmentProviderHandles: handles,
  agentModelConnections: connections,
  agentModels: models,
  agentRuns: runs,
} = schema;

type FileTarget = Extract<AttachmentInputs["pdf"], { transport: "file" }>;
type Input = AttachmentContext & { messageId: string };
type Handle = typeof handles.$inferSelect;

function unavailable() {
  // SDK errors may contain the remote ID or request metadata.
  return new Error("Provider PDF unavailable");
}

async function claim(tx: DatabaseTransaction, fileId: number, target: FileTarget) {
  const { connectionId, connectionVersion } = target;
  const key = and(
    eq(handles.fileId, fileId),
    eq(handles.connectionId, connectionId),
    eq(handles.connectionVersion, connectionVersion),
    inArray(handles.status, ["ready", "uploading"]),
  );
  const [current] = await tx.select().from(handles).where(key).for("update");
  if (current?.status === "uploading") return;
  if (current) {
    if (current.expiresAt!.getTime() > Date.now()) return current;
    await settleProviderFile(tx, current.id, "expired");
  }
  const [created] = await tx
    .insert(handles)
    .values({
      fileId,
      connectionId,
      connectionVersion,
      provider: "openai",
      status: "uploading",
      nextAttemptAt: sql`now() + interval '1 minute'`,
    })
    .onConflictDoNothing()
    .returning();
  return created;
}

export async function providerFile(
  runtime: ApiRuntime,
  input: Input,
  file: schema.FileRow,
  target: FileTarget,
  signal: AbortSignal,
) {
  const { db, modelAccess } = runtime;
  const { threadId, messageId, auth } = input;
  const fileId = file.id;
  const selection = { messageId, attachmentIds: [fileId] };
  const runId = auth.agentRun?.runId;
  if (!runId) throw unavailable();

  // Lock exactly the records that can retire a copy. The HTTP call itself
  // remains outside this transaction, including the upload-response window.
  async function authorized<T>(apply: (tx: DatabaseTransaction) => Promise<T>) {
    signal.throwIfAborted();
    return withSigningAccess(runtime, auth, [fileId], async (tx, actor) => {
      const visible = await visibleMessageFiles(
        tx,
        actor,
        { ...input, apiKeyId: auth.apiKeyId, enableDemoModules: runtime.enableDemoModules },
        [selection],
      );
      if (!visible.get(messageId)?.has(fileId)) throw unavailable();
      const [active] = await tx
        .select({ id: runs.runId })
        .from(runs)
        .where(and(eq(runs.runId, runId!), eq(runs.threadId, threadId), eq(runs.status, "running")))
        .for("share");
      if (!active) throw unavailable();
      const [model] = await tx
        .select({ id: models.id })
        .from(models)
        .where(
          and(
            eq(models.id, target.modelId),
            eq(models.name, target.name),
            eq(models.type, "chat"),
            eq(models.enabled, true),
            eq(models.connectionId, target.connectionId),
          ),
        )
        .for("share");
      if (!model) throw unavailable();
      const [connection] = await tx
        .select()
        .from(connections)
        .where(
          and(
            eq(connections.id, target.connectionId),
            eq(connections.provider, "openai"),
            eq(connections.accessVersion, target.connectionVersion),
          ),
        )
        .for("share");
      if (!connection) throw unavailable();
      signal.throwIfAborted();
      return { connection, result: await apply(tx) };
    });
  }

  async function check(copy: Handle) {
    await authorized(async (tx) => {
      const [valid] = await tx
        .select({ id: handles.id })
        .from(handles)
        .where(
          and(
            eq(handles.id, copy.id),
            eq(handles.status, copy.status),
            gt(handles.nextAttemptAt, sql`clock_timestamp()`),
          ),
        );
      if (!valid) throw unavailable();
    });
  }

  while (true) {
    const { connection, result: copy } = await authorized((tx) => claim(tx, fileId, target));
    if (!copy) {
      await delay(150, undefined, { signal });
      continue;
    }
    let sent = false;
    const files = openAiFiles(modelAccess, connection, async () => {
      await check(copy);
      sent = true;
    });
    if (copy.status === "ready") {
      try {
        const existing = await files.retrieve(copy.remoteId!, { signal });
        if (existing.id !== copy.remoteId) throw unavailable();
        await check(copy);
        return existing.id;
      } catch (error) {
        if (!missingFile(error)) throw unavailable();
        await db.transaction((tx) => settleProviderFile(tx, copy.id, "absent"));
        continue;
      }
    }

    let uploaded;
    try {
      const bytes = await readMedia(runtime.objectStorage, file, signal);
      signal.throwIfAborted();
      uploaded = await files.create(
        {
          file: new File([bytes], "attachment.pdf", { type: "application/pdf" }),
          purpose: "user_data",
          expires_after: { anchor: "created_at", seconds: EXPIRES_AFTER_SECONDS },
        },
        { signal },
      );
      if (typeof uploaded.id !== "string" || !uploaded.id) throw unavailable();
    } catch (error) {
      if (sent && !rejectedUpload(error)) await unconfirmedProviderFile(db, copy.id);
      else await db.delete(handles).where(eq(handles.id, copy.id));
      throw unavailable();
    }

    // Commit the provider receipt before checking authorization again. A
    // revoked run, rotated credential or failed publication must leave an
    // independently reclaimable record, even when the original has gone.
    const { id: remoteId, expires_at: expiry, created_at: created } = uploaded;
    const expiresAt =
      expiry && Number.isSafeInteger(expiry) && expiry > 0 && expiry <= 8_640_000_000_000
        ? new Date(expiry * 1000)
        : null;
    await db
      .update(handles)
      .set({
        remoteId,
        expiresAt,
        status: sql`case when ${handles.status}='uploading' then 'uploading' else 'pending_cleanup' end`,
        nextAttemptAt: sql`case when ${handles.status}='uploading' then ${handles.nextAttemptAt} else now() end`,
      })
      .where(eq(handles.id, copy.id));
    try {
      if (
        !expiresAt ||
        !Number.isSafeInteger(created) ||
        expiresAt.getTime() <= created * 1000 ||
        expiresAt.getTime() <= Date.now() ||
        expiresAt.getTime() > (created + EXPIRES_AFTER_SECONDS) * 1000
      )
        throw unavailable();
      await authorized(async (tx) => {
        const [published] = await tx
          .update(handles)
          .set({ status: "ready", nextAttemptAt: expiresAt })
          .where(
            and(
              eq(handles.id, copy.id),
              eq(handles.status, "uploading"),
              gt(handles.expiresAt, sql`clock_timestamp()`),
            ),
          )
          .returning({ id: handles.id });
        if (!published) throw unavailable();
      });
      return remoteId;
    } catch {
      await db
        .update(handles)
        .set({ status: "pending_cleanup", nextAttemptAt: sql`now()` })
        .where(and(eq(handles.id, copy.id), eq(handles.status, "uploading")));
      if (!expiresAt)
        await cleanupProviderFiles(db, modelAccess, AbortSignal.timeout(15_000), copy.id);
      throw unavailable();
    }
  }
}
