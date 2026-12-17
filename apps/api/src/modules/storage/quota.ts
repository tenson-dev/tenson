import { type Database, type DatabaseTransaction, schema } from "@workspace/db";
import { and, eq, inArray, or, sql } from "drizzle-orm";

import { enforceQuota, type Metering } from "../metering/policies";

const { sysFiles: files, usageQuotas: q } = schema;
type StoredFile = Pick<schema.FileRow, "id" | "createdBy" | "deptId" | "sizeBytes">;

// Storage is outstanding capacity, not a sum of uploads since the start of the month.
// Lock matching policies in the same order for confirmation and cleanup. Read the balance
// in a fresh snapshot after waiting, including Pending Cleanup until deletion succeeds.
async function storageQuotas(tx: DatabaseTransaction, batch: StoredFile[]) {
  const rules = await tx
    .select({ id: q.id, period: q.period, limit: q.limit, deptId: q.deptId, userId: q.userId })
    .from(q)
    .where(
      and(
        eq(q.metricCode, "storage.bytes"),
        or(
          eq(q.scopeType, "global"),
          inArray(q.deptId, [...new Set(batch.map((file) => file.deptId))]),
          inArray(q.userId, [...new Set(batch.map((file) => file.createdBy))]),
        ),
      ),
    )
    .orderBy(q.id)
    .for("update");
  const ids = rules.filter((rule) => rule.period === "month").map((rule) => rule.id);
  const balances = !ids.length
    ? []
    : await tx
        .select({
          id: q.id,
          used: sql<string>`(
            SELECT coalesce(sum(${files.sizeBytes}), 0)::text FROM ${files}
            WHERE ${files.storageMetered} AND ${files.status} <> 'cleaned'
              AND (${q.deptId} IS NULL OR ${q.deptId} = ${files.deptId})
              AND (${q.userId} IS NULL OR ${q.userId} = ${files.createdBy})
          )`,
        })
        .from(q)
        .where(inArray(q.id, ids));
  const capacity = new Map(balances.map((row) => [row.id, { used: BigInt(row.used) }]));
  return rules.map((rule) => ({ ...rule, capacity: capacity.get(rule.id) }));
}

export async function chargeStorage(tx: DatabaseTransaction, metering: Metering, file: StoredFile) {
  await enforceQuota(metering, await storageQuotas(tx, [file]), {
    metricCode: "storage.bytes",
    quantity: BigInt(file.sizeBytes),
  });
}

export async function releaseStorage(db: Database, metering: Metering, cleaned: StoredFile[]) {
  if (!cleaned.length) return;
  for (const file of cleaned) recordStorage(metering, file, "clean");
  await db.transaction(async (tx) => {
    const rules = await storageQuotas(tx, cleaned);
    for (const rule of rules) {
      if (!rule.capacity) continue;
      const quantity = cleaned.reduce(
        (total, file) =>
          (rule.deptId === null || rule.deptId === file.deptId) &&
          (rule.userId === null || rule.userId === file.createdBy)
            ? total + BigInt(file.sizeBytes)
            : total,
        0n,
      );
      // Reconstruct the pre-credit balance from committed Files, not a stale Redis
      // value: another confirmation may have reconciled this deletion already.
      const used = rule.capacity.used + quantity;
      await metering.guard.release([{ ...rule, capacity: { used } }], { quantity });
    }
  });
}

export function recordStorage(metering: Metering, file: StoredFile, action: "confirm" | "clean") {
  metering.record({
    metricCode: "storage.bytes",
    userId: file.createdBy,
    deptId: file.deptId,
    quantity: BigInt(action === "confirm" ? file.sizeBytes : -file.sizeBytes),
    idempotencyKey: `storage:${file.id}:${action}`,
    metadata: { fileId: file.id },
  });
}
