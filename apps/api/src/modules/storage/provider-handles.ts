import { type DatabaseTransaction, schema } from "@workspace/db";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";

const { agentAttachmentProviderHandles: handles } = schema;

// Runtime claims take shared locks on both resources. The writer holds the
// corresponding exclusive lock until revocation and the source edit commit.
function retire(tx: DatabaseTransaction, target: SQL) {
  return tx
    .update(handles)
    .set({
      status: "pending_cleanup",
      // A late response still needs its original row to record the remote ID.
      nextAttemptAt: sql`case when ${handles.status} = 'uploading' then ${handles.nextAttemptAt} else now() end`,
    })
    .where(and(target, inArray(handles.status, ["uploading", "ready"])));
}

export function retireConnectionHandles(tx: DatabaseTransaction, id: string) {
  return retire(tx, eq(handles.connectionId, id));
}

export function retireFileHandles(tx: DatabaseTransaction, fileIds: number[]) {
  return retire(tx, inArray(handles.fileId, fileIds));
}
