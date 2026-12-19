import { type DatabaseTransaction, schema } from "@workspace/db";
import { and, eq, inArray, notExists, sql, type SQL } from "drizzle-orm";

import { inChat } from "../attachments/references";

const { agentAttachmentProviderHandles: handles, sysAttachments: links } = schema;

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

export function retireUnusedHandles(tx: DatabaseTransaction, fileIds: number[]) {
  const referenced = tx
    .select({ id: links.fileId })
    .from(links)
    .where(and(eq(links.fileId, handles.fileId), inChat));
  return retire(tx, and(inArray(handles.fileId, fileIds), notExists(referenced))!);
}
