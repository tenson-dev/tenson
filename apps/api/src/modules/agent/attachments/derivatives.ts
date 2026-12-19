import { setTimeout as delay } from "node:timers/promises";

import type { AttachmentContext, AttachmentSelection } from "@workspace/agent/server";
import { type DatabaseTransaction, type DbSelectable, schema } from "@workspace/db";
import {
  DEFAULT_PRESIGNED_URL_TTL_SECONDS,
  type MessageAttachmentView as AttachmentView,
} from "@workspace/shared";
import { and, eq, gt, inArray, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import { readMedia } from "../../storage/content";
import { DERIVATIVE_VERSION } from "../../storage/derivatives";
import { assertStorageHasCapacity } from "../../storage/quota";
import { renderImage } from "./images";
import {
  type AttachmentIdentity,
  metadata,
  visibleMessageFiles,
  withSigningAccess,
} from "./references";

const copies = schema.agentAttachmentDerivatives;
type Derivative = typeof copies.$inferSelect;
type Purpose = Derivative["purpose"];
type AccessContext = Pick<AttachmentContext, "agentId" | "threadId"> & { auth: AttachmentIdentity };
type Original = AccessContext & { messageId: string; fileId: number };
type Page = Awaited<ReturnType<typeof visibleMessageFiles>>;

function denied() {
  return DomainError.forbidden("errors.attachmentUnavailable");
}

function access<T>(
  runtime: ApiRuntime,
  input: AccessContext,
  selections: AttachmentSelection[],
  action: (tx: DatabaseTransaction, visible: Page) => Promise<T>,
) {
  const ids = selections.flatMap((row) => row.attachmentIds);
  return withSigningAccess(runtime, input.auth, ids, async (tx, actor) => {
    const visible = await visibleMessageFiles(
      tx,
      actor,
      {
        ...input,
        apiKeyId: input.auth.apiKeyId,
        enableDemoModules: runtime.enableDemoModules,
      },
      selections,
    );
    return action(tx, visible);
  });
}

function withOriginal<T>(
  runtime: ApiRuntime,
  original: Original,
  action: (tx: DatabaseTransaction, file: schema.FileRow) => Promise<T>,
) {
  const { fileId, messageId } = original;
  return access(
    runtime,
    original,
    [{ messageId, attachmentIds: [fileId] }],
    async (tx, visible) => {
      const file = visible.get(messageId)?.get(fileId);
      if (!file) throw denied();
      return action(tx, file);
    },
  );
}

interface PdfPage {
  pageNumber: number;
  render: () => Promise<Buffer>;
}

function keyFor(fileId: number, purpose: Purpose, pageNumber = 0) {
  return and(
    eq(copies.fileId, fileId),
    eq(copies.purpose, purpose),
    eq(copies.pageNumber, pageNumber),
    eq(copies.version, DERIVATIVE_VERSION),
  );
}

async function prepare(
  runtime: ApiRuntime,
  input: Original,
  purpose: Purpose,
  signal: AbortSignal,
  page?: PdfPage,
) {
  const { fileId } = input;
  const { db, objectStorage: storage } = runtime;
  const pageNumber = page?.pageNumber ?? 0;
  const key = keyFor(fileId, purpose, pageNumber);
  signal.throwIfAborted();
  const claim = await withOriginal(runtime, input, async (tx, file) => {
    const [owner] = await tx
      .insert(copies)
      .values({
        fileId,
        purpose,
        pageNumber,
        version: DERIVATIVE_VERSION,
        writeUntil: sql`now()+ interval '1 minute'`,
      })
      .onConflictDoNothing()
      .returning();
    return owner && { file, owner };
  });
  if (!claim) {
    // Another process may own the generation. Never start a second PUT
    // or take over its key. A cancelled or timed-out generation is unusable.
    while (true) {
      const [row] = await db.select().from(copies).where(key);
      if (row?.status === "ready") return;
      if (
        !row?.writeUntil ||
        row.status === "pending_cleanup" ||
        row.writeUntil.getTime() <= Date.now()
      )
        throw denied();
      await delay(60, undefined, { signal });
    }
  }

  const owned = eq(copies.generation, claim.owner.generation);
  const live = and(owned, gt(copies.writeUntil, sql`clock_timestamp()`));
  let written = false;
  try {
    const data = page
      ? await page.render()
      : await renderImage(
          await readMedia(storage, claim.file, signal),
          purpose === "thumbnail" ? 320 : undefined,
        );
    const objectKey = "agent-derivatives/" + claim.owner.generation + ".webp";
    await withOriginal(runtime, input, async (tx) => {
      await assertStorageHasCapacity(tx, runtime.settings, data.length, { lock: true });
      const [reserved] = await tx
        .update(copies)
        .set({
          status: "writing",
          objectKey,
          sizeBytes: data.length,
          writeUntil: sql`clock_timestamp()+ interval '1 minute'`,
        })
        .where(and(live, eq(copies.status, "generating")))
        .returning();
      if (!reserved) throw denied();
    });
    // Bound the S3 operation inside the reservation deadline. Cleanup after
    // a crash waits past this request window before checking the private key.
    const writing = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    writing.throwIfAborted();
    await storage.putObject({
      key: objectKey,
      body: data,
      contentType: "image/webp",
      signal: writing,
    });
    written = true;
    const head = await storage.headObject(objectKey, writing);
    if (!head.exists || head.sizeBytes !== data.length || head.contentType !== "image/webp")
      throw new Error("Invalid stored image");
    writing.throwIfAborted();
    await withOriginal(runtime, input, async (tx) => {
      const [published] = await tx
        .update(copies)
        .set({ status: "ready", generatedAt: sql`now()`, writeUntil: null })
        .where(and(live, eq(copies.status, "writing")))
        .returning();
      if (!published) throw denied();
    });
  } catch (error) {
    // A capacity rejection has no object and needs no cleanup delay. Once a
    // PUT may have started only the cleanup worker can release its bytes.
    await db.delete(copies).where(and(owned, eq(copies.status, "generating")));
    await db
      .update(copies)
      .set({ status: "pending_cleanup", ...(written ? { writeUntil: null } : {}) })
      .where(and(owned, inArray(copies.status, ["writing", "pending_cleanup"])));
    throw error;
  }
}

async function signedImage(runtime: ApiRuntime, row: Derivative) {
  const expiresInSeconds = DEFAULT_PRESIGNED_URL_TTL_SECONDS;
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
  const previewUrl = await runtime.objectStorage.createPresignedDownloadUrl({
    key: row.objectKey!,
    fileName: "image.webp",
    contentType: "image/webp",
    expiresInSeconds,
  });
  return { previewUrl, expiresAt };
}

export async function modelImageUrl(
  runtime: ApiRuntime,
  input: Original,
  signal: AbortSignal,
  page?: PdfPage,
) {
  await prepare(runtime, input, "model", signal, page);
  return withOriginal(runtime, input, async (tx) => {
    const [row] = await tx
      .select()
      .from(copies)
      .where(and(keyFor(input.fileId, "model", page?.pageNumber), eq(copies.status, "ready")));
    if (!row) throw denied();
    return (await signedImage(runtime, row)).previewUrl;
  });
}

async function thumbnails(db: DbSelectable, ids: number[]) {
  const rows = await db
    .select()
    .from(copies)
    .where(
      and(
        inArray(copies.fileId, ids),
        eq(copies.purpose, "thumbnail"),
        eq(copies.version, DERIVATIVE_VERSION),
        eq(copies.status, "ready"),
      ),
    );
  return new Map(rows.map((row) => [row.fileId, row]));
}

export async function imageViews(
  runtime: ApiRuntime,
  input: AccessContext & { selections: AttachmentSelection[] },
  initial: Page,
  signal: AbortSignal,
  previewOther?: (file: schema.FileRow) => Promise<{ downloadUrl: string; expiresAt: string }>,
) {
  const requested = new Map<number, string>();
  for (const [messageId, files] of initial) {
    for (const [fileId, file] of files) {
      if (metadata(file).kind === "image") requested.set(fileId, messageId);
    }
  }
  const ids = [...requested.keys()];
  const errors = new Map<number, AttachmentView["previewError"]>();
  const ready = await thumbnails(runtime.db, ids);
  for (const [fileId, messageId] of requested) {
    if (ready.has(fileId)) continue;
    try {
      await prepare(runtime, { ...input, fileId, messageId }, "thumbnail", signal);
    } catch (error) {
      signal.throwIfAborted();
      // A source can be revoked during generation. The final visibility check
      // excludes that file without invalidating other previews in the message.
      if (
        previewOther &&
        !(error instanceof DomainError && error.messageKey === "errors.attachmentUnavailable")
      )
        throw error;
      errors.set(
        fileId,
        error instanceof DomainError && error.messageKey === "errors.storageQuotaExceeded"
          ? "STORAGE_LIMIT"
          : "PREVIEW_FAILED",
      );
    }
  }
  // Recheck the page in one batch after all slow work. A revoked item
  // cannot retain its name even when the thumbnail was already available.
  return access(runtime, input, input.selections, async (tx, visible) => {
    const published = await thumbnails(tx, ids);
    const result = new Map<string, Map<number, AttachmentView>>();
    for (const [messageId, files] of visible) {
      const entries = new Map<number, AttachmentView>();
      for (const [id, file] of files) {
        const image = published.get(id);
        const item: AttachmentView = metadata(file);
        if (image) Object.assign(item, await signedImage(runtime, image));
        else if (item.kind === "image") item.previewError = errors.get(id) ?? "PREVIEW_FAILED";
        else if (previewOther) {
          const { downloadUrl, expiresAt } = await previewOther(file);
          Object.assign(item, { previewUrl: downloadUrl, expiresAt });
        }
        entries.set(id, item);
      }
      result.set(messageId, entries);
    }
    return result;
  });
}
