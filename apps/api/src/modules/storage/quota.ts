import { type Database, type DatabaseTransaction, schema } from "@tenson/db";
import { FILE_STATUSES } from "@tenson/shared";
import { storageMaxBytesSetting } from "@tenson/shared/settings";
import { and, gt, ne, or, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { resolveStrictSetting, type SettingsReader } from "../settings/reader";

const files = schema.sysFiles;

export function resolveStorageMaxBytes(settings: SettingsReader): Promise<number> {
  return resolveStrictSetting(settings, storageMaxBytesSetting);
}

async function queryOccupiedStorageBytes(db: Database | DatabaseTransaction): Promise<bigint> {
  const derivatives = schema.agentAttachmentDerivatives;
  const [row] = await db
    .select({
      used: sql<string>`(coalesce(sum(${files.sizeBytes}), 0) + (select coalesce(sum(${derivatives.sizeBytes}), 0) from ${derivatives}))::text`,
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
  db: Database | DatabaseTransaction,
  settings: SettingsReader,
  additionalBytes: number,
  options?: { readonly lock?: boolean },
): Promise<void> {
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
