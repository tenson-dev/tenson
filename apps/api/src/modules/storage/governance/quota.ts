import { type DatabaseTransaction, schema } from "@tenson/db";
import { FILE_STATUSES } from "@tenson/shared";
import { storageMaxBytesSetting } from "@tenson/shared/settings";
import { and, gt, ne, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { resolveStrictSetting, type SettingsReader } from "../../settings/reader";
import type { FileResourceContributor } from "../extensions";

const files = schema.sysFiles;

export function resolveStorageMaxBytes(settings: SettingsReader): Promise<number> {
  return resolveStrictSetting(settings, storageMaxBytesSetting);
}

async function queryOccupiedStorageBytes(
  db: DatabaseTransaction,
  resources: readonly FileResourceContributor[],
): Promise<bigint> {
  // Count originals and every contributed resource in the same database snapshot.
  const occupied = sql.join(
    [
      sql`coalesce(sum(${files.sizeBytes}), 0)`,
      ...resources.map((resource) => resource.occupiedBytes),
    ],
    sql` + `,
  );
  const [row] = await db
    .select({
      used: sql<string>`(${occupied})::text`,
    })
    .from(files)
    .where(
      and(
        ne(files.status, FILE_STATUSES.CLEANED),
        or(ne(files.status, FILE_STATUSES.PENDING), gt(files.expiresAt, sql`clock_timestamp()`)),
      ),
    );
  return BigInt(row?.used ?? "0");
}

export async function assertStorageHasCapacity(
  db: DatabaseTransaction,
  settings: SettingsReader,
  additionalBytes: number,
  resources: readonly FileResourceContributor[],
): Promise<void> {
  const maxBytes = await resolveStorageMaxBytes(settings);
  if (maxBytes <= 0) return;
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('managed-file-storage-cap'))`);
  const used = await queryOccupiedStorageBytes(db, resources);
  if (used + BigInt(additionalBytes) > BigInt(maxBytes)) {
    throw DomainError.badRequest("errors.storageQuotaExceeded");
  }
}
