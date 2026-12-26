import { type DatabaseTransaction, schema } from "@tenson/db";
import { and, inArray, not, type SQL } from "drizzle-orm";

import { retireDerivatives } from "./derivative-cleanup";
import { hasChatReference, inChat } from "./links";
import { retireFileHandles } from "./provider/handles";

const { sysFiles, sysAttachments } = schema;

// Both removal paths hold the File locks. Count all remaining chat references,
// including those outside the current User's Data Scope, before retiring media.
export async function removeChatReferences(
  tx: DatabaseTransaction,
  ids: number[],
  selection?: SQL,
) {
  await tx
    .delete(sysAttachments)
    .where(and(inChat, inArray(sysAttachments.fileId, ids), selection));
  const unlinked = await tx
    .select({ id: sysFiles.id })
    .from(sysFiles)
    .where(and(inArray(sysFiles.id, ids), not(hasChatReference(tx, sysFiles.id))));
  if (!unlinked.length) return;
  const retired = unlinked.map((row) => row.id);
  await retireDerivatives(tx, retired);
  await retireFileHandles(tx, retired);
}
