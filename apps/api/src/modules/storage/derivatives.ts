import { type Database, type DatabaseTransaction, type DbSelectable, schema } from "@workspace/db";
import { FILE_STATUSES } from "@workspace/shared";
import { and, eq, exists, gt, inArray, isNull, lt, lte, ne, not, or, sql } from "drizzle-orm";

import { logger } from "../../lib/observability";
import { inChat } from "../attachments/references";
import { DELETE_OBJECTS_BATCH_SIZE, type ObjectStorageClient } from "./s3";

export const DERIVATIVE_VERSION = 1;
const { agentAttachmentDerivatives: copies, sysAttachments: links, sysFiles: files } = schema;

function referenced(
  db: DbSelectable,
  fileId:
    | typeof copies.fileId
    | typeof schema.agentAttachmentTranscripts.fileId
    | typeof schema.agentAttachmentTranscriptionTasks.fileId = copies.fileId,
) {
  return exists(
    db
      .select({ id: links.fileId })
      .from(links)
      .where(and(eq(links.fileId, fileId), inChat)),
  );
}

// A cancelled PUT can still be in flight. Keep its reservation and deadline
// until the writer confirms completion or the storage request times out.
const retire = {
  status: "pending_cleanup",
  writeUntil: sql`case when ${copies.status}='writing' then ${copies.writeUntil} end`,
} as const;

export async function retireUnusedDerivatives(tx: DatabaseTransaction, ids: number[]) {
  // Standalone Files can outlive the conversation that authorized derived media.
  for (const table of [
    schema.agentAttachmentTranscriptionTasks,
    schema.agentAttachmentTranscripts,
  ]) {
    await tx
      .delete(table)
      .where(and(inArray(table.fileId, ids), not(referenced(tx, table.fileId))));
  }
  await tx
    .update(copies)
    .set(retire)
    .where(
      and(inArray(copies.fileId, ids), ne(copies.status, "pending_cleanup"), not(referenced(tx))),
    );
}

export function hasDerivatives(db: DbSelectable) {
  return exists(db.select({ id: copies.fileId }).from(copies).where(eq(copies.fileId, files.id)));
}

export async function purgeDerivatives(
  db: Database,
  storage: ObjectStorageClient,
  now: Date,
  signal?: AbortSignal,
) {
  const original = exists(
    db
      .select({ id: files.id })
      .from(files)
      .where(
        and(
          eq(files.id, copies.fileId),
          eq(files.status, FILE_STATUSES.READY),
          isNull(files.expiresAt),
        ),
      ),
  );
  // Repair abandoned generations after a crash, including retired rules
  // whose originals are intentionally retained as Standalone Files.
  await db
    .update(copies)
    .set(retire)
    .where(
      and(
        ne(copies.status, "pending_cleanup"),
        or(
          lt(copies.version, DERIVATIVE_VERSION),
          lte(copies.writeUntil, now),
          not(original),
          not(referenced(db)),
        ),
      ),
    );
  const due = and(
    eq(copies.status, "pending_cleanup"),
    or(isNull(copies.writeUntil), lte(copies.writeUntil, now)),
  );
  await db.delete(copies).where(and(due, isNull(copies.objectKey)));
  let cursor: string | undefined;
  while (true) {
    signal?.throwIfAborted();
    const batch = await db
      .select({ key: copies.objectKey, id: copies.generation })
      .from(copies)
      .where(and(due, cursor ? gt(copies.generation, cursor) : undefined))
      .orderBy(copies.generation)
      .limit(DELETE_OBJECTS_BATCH_SIZE);
    if (!batch.length) break;
    const keys = batch.flatMap(({ key }) => (key ? [key] : []));
    if (keys.length) {
      try {
        const { confirmedKeys } = await storage.deleteObjects(keys, signal);
        if (confirmedKeys.size)
          await db.delete(copies).where(and(due, inArray(copies.objectKey, [...confirmedKeys])));
        if (confirmedKeys.size !== keys.length)
          logger.warn({ scope: "storage:derivatives" }, "Some image removals remain unconfirmed");
      } catch {
        signal?.throwIfAborted();
        logger.error({ scope: "storage:derivatives" }, "Image removal failed and will be retried");
      }
    }
    if (batch.length < DELETE_OBJECTS_BATCH_SIZE) break;
    cursor = batch.at(-1)!.id;
  }
}
