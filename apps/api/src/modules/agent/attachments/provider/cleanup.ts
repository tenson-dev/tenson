import { type Database, type DatabaseTransaction, schema } from "@tenson/db";
import { and, eq, isNull, lte, ne, sql } from "drizzle-orm";

import { captureApiException, logger } from "../../../../lib/infra/observability";
import type { ModelAccess } from "../../models/connection";
import { missingFile, openAiFiles } from "../../models/files";

const { agentAttachmentProviderHandles: handles, agentModelConnections: connections } = schema;
type Handle = typeof handles.$inferSelect;

export async function settleProviderFile(
  tx: DatabaseTransaction,
  id: string,
  result: "deleted" | "absent" | "expired",
) {
  const [removed] = await tx
    .delete(handles)
    .where(eq(handles.id, id))
    .returning({ fileId: handles.fileId });
  if (!removed) return;
  await tx.insert(schema.sysAuditLogs).values({
    actorType: "agent",
    action: "agent:attachment:provider-cleanup",
    method: "WORKER",
    path: `/api/files/${removed.fileId}`,
    statusCode: 200,
    durationMs: 0,
    payload: { meta: { fileId: removed.fileId, result } },
  });
}

export async function unconfirmedProviderFile(db: Database, id: string, remoteId?: string) {
  // A timed-out upload can return between the cleanup claim and this write.
  // Never discard its new receipt or take it out of the cleanup queue.
  const [row] = await db
    .update(handles)
    .set({ status: "unconfirmed" })
    .where(
      and(eq(handles.id, id), remoteId ? eq(handles.remoteId, remoteId) : isNull(handles.remoteId)),
    )
    .returning({ fileId: handles.fileId });
  if (!row) return;
  const scope = "agent:provider-cleanup";
  const error = new Error("Remote PDF removal and expiration could not be confirmed");
  logger.error({ scope, fileId: row.fileId }, error.message);
  captureApiException(error, { scope, extra: { fileId: row.fileId } });
}

function originalConnection(db: Database, file: Handle) {
  return db
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.id, file.connectionId),
        eq(connections.accessVersion, file.connectionVersion),
        eq(connections.provider, file.provider),
      ),
    );
}

async function remove(db: Database, access: ModelAccess, file: Handle, signal: AbortSignal) {
  const { id, remoteId, expiresAt } = file;
  const settle = (result: "deleted" | "absent" | "expired") =>
    db.transaction((tx) => settleProviderFile(tx, id, result));
  if (expiresAt && expiresAt.getTime() <= Date.now()) return settle("expired");
  if (!remoteId) return unconfirmedProviderFile(db, id);
  const [connection] = await originalConnection(db, file);
  if (connection) {
    try {
      const files = openAiFiles(access, connection, async () => {
        if (!(await originalConnection(db, file)).length)
          throw new Error("Files connection changed");
      });
      const response = await files.delete(remoteId, { signal });
      if (response.deleted === true && response.id === remoteId) return settle("deleted");
    } catch (error) {
      signal.throwIfAborted();
      if (missingFile(error)) return settle("absent");
    }
  }
  // A deleted or replaced credential cannot be recovered by retrying. Only
  // an expiry confirmed by the provider can settle that record.
  if (!expiresAt) return unconfirmedProviderFile(db, id, remoteId);
  const nextAttemptAt = connection
    ? new Date(Math.min(expiresAt.getTime(), Date.now() + 60_000))
    : expiresAt;
  await db.update(handles).set({ nextAttemptAt }).where(eq(handles.id, id));
}

export async function cleanupProviderFiles(
  db: Database,
  access: ModelAccess,
  signal: AbortSignal,
  specificId?: string,
) {
  // Claim only one remote operation at once and release the lock before
  // network I/O. Another Worker may resume it after a crash or shutdown.
  for (let i = 0; i < 50; i++) {
    signal.throwIfAborted();
    const file = await db.transaction(async (tx) => {
      const [next] = await tx
        .select()
        .from(handles)
        .where(
          and(
            ne(handles.status, "unconfirmed"),
            lte(handles.nextAttemptAt, sql`now()`),
            specificId ? eq(handles.id, specificId) : undefined,
          ),
        )
        .orderBy(handles.nextAttemptAt)
        .limit(1)
        .for("update", { skipLocked: true });
      if (!next) return;
      await tx
        .update(handles)
        .set({
          status: "pending_cleanup",
          attempts: sql`${handles.attempts} + 1`,
          nextAttemptAt: sql`now() + interval '1 minute'`,
        })
        .where(eq(handles.id, next.id));
      return next;
    });
    if (!file) return;
    await remove(db, access, file, signal);
    if (specificId) return;
  }
}
