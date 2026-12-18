import { type Database, type DatabaseTransaction, schema } from "@workspace/db";
import { ERROR_CODES, FILE_STATUSES } from "@workspace/shared";
import { storageMaxBytesSetting } from "@workspace/shared/settings";
import { notInArray, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { SettingsReader } from "../settings/reader";

const files = schema.sysFiles;
const NON_OCCUPIED_STATUSES = [FILE_STATUSES.PENDING, FILE_STATUSES.CLEANED] as const;

export async function resolveStorageMaxBytes(settings: SettingsReader): Promise<number> {
  const resolved = await settings.resolve(storageMaxBytesSetting);
  if (resolved.source === "invalid") {
    throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
  }
  return resolved.value;
}

async function queryOccupiedStorageBytes(db: Database | DatabaseTransaction): Promise<bigint> {
  const [row] = await db
    .select({
      used: sql<string>`coalesce(sum(${files.sizeBytes}), 0)::text`,
    })
    .from(files)
    .where(notInArray(files.status, [...NON_OCCUPIED_STATUSES]));
  return BigInt(row?.used ?? "0");
}

export async function assertStorageHasCapacity(
  db: Database | DatabaseTransaction,
  settings: SettingsReader | undefined,
  additionalBytes: number,
  options?: { readonly lock?: boolean },
): Promise<void> {
  if (!settings) return;
  const maxBytes = await resolveStorageMaxBytes(settings);
  if (maxBytes <= 0) return;
  if (options?.lock) {
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('managed-file-storage-cap'))`);
  }
  const used = await queryOccupiedStorageBytes(db);
  if (used + BigInt(additionalBytes) > BigInt(maxBytes)) {
    throw DomainError.badRequest("errors.storageQuotaExceeded");
  }
}
