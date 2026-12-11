import { systemSettings } from "@workspace/shared/settings";
import { sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { type AuditDiffCapture, recordCommittedAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import type { ConfigValues } from "./values";

// A row lock cannot serialize a group's first override or a reset of an absent key.
export function lockSettingsGroup(tx: DatabaseTransaction, group: string) {
  return tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('system-settings'), hashtext(${group}))`,
  );
}

export function validateConfigValue(key: string, value: string): string {
  const definition = systemSettings.get(key);
  if (!definition) return value;
  const result = definition.parseStored(value);
  if (!result.success) throw DomainError.badRequest("errors.managedConfigInvalidValue", { key });
  return definition.serialize(result.data);
}

interface ConfigMutation<T> {
  result: T;
  cacheKeys: readonly string[];
  diff?: AuditDiffCapture;
  statusCode?: number;
}

export function createConfigWriter(values: ConfigValues) {
  return async function write<T>(persisted: Promise<ConfigMutation<T>>): Promise<T> {
    const { result, cacheKeys, diff, statusCode } = await persisted;
    if (diff) await recordCommittedAuditDiff(diff, statusCode);
    // Accepted keys can still have stale cache entries after an earlier commit, even on a no-op.
    await values.invalidate(...cacheKeys);
    return result;
  };
}
