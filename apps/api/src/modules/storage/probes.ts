import { type DatabaseTransaction, type DbSelectable, schema } from "@workspace/db";
import {
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  filePreviewKind,
  agentAudioContainer,
} from "@workspace/shared";
import { and, eq, inArray, sql } from "drizzle-orm";

export const PROBE_VERSION = 1;
const probes = schema.agentAttachmentProbes;
export type Probe = typeof probes.$inferSelect;

export function needsProbe(mimeType: string) {
  const kind = filePreviewKind(mimeType);
  return kind === "image" || kind === "pdf" || !!agentAudioContainer(mimeType);
}

export async function fileProbes(db: DbSelectable, ids: number[]) {
  if (!ids.length) return new Map<number, Probe>();
  const rows = await db
    .select()
    .from(probes)
    .where(and(inArray(probes.fileId, ids), eq(probes.version, PROBE_VERSION)));
  return new Map(rows.map((row) => [row.fileId, row]));
}

export async function requestProbes(
  tx: DatabaseTransaction,
  ids: number[],
  requester: Probe["requester"],
) {
  if (!ids.length) return;
  await tx
    .insert(probes)
    .values(ids.map((fileId) => ({ fileId, version: PROBE_VERSION, requester })))
    .onConflictDoUpdate({
      target: [probes.fileId, probes.version],
      set: { status: "pending", reasonCode: null, requester, updatedAt: sql`now()` },
      setWhere: eq(probes.status, "failed"),
    });
}

// The Worker discovers committed rows. Both release paths register the check
// in the File transaction, without making release depend on Redis.
export async function probeReleasedDraft(tx: DatabaseTransaction, file: schema.FileRow) {
  if (
    file.status === FILE_STATUSES.READY &&
    file.bizType === FILE_BIZ_TYPES.AGENT_ATTACHMENT &&
    needsProbe(file.mimeType)
  ) {
    await requestProbes(tx, [file.id], null);
  }
}
