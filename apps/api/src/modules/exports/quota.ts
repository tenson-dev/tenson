import { type Database, type DatabaseTransaction, schema } from "@workspace/db";
import type { Quota } from "@workspace/metering";
import type { AuthzSnapshot } from "@workspace/shared";
import { inArray } from "drizzle-orm";

import { enforceQuota, type Metering, quotaFilter } from "../metering/policies";

const q = schema.usageQuotas;
const metricCode = "export.rows";
type Reservation = NonNullable<schema.ExportJobRow["quotaReservation"]>;

export function exportQuotas(
  db: Database | DatabaseTransaction,
  actor: Pick<AuthzSnapshot, "userId" | "deptId">,
) {
  return db
    .select({ id: q.id, period: q.period, limit: q.limit })
    .from(q)
    .where(quotaFilter({ ...actor, metricCode }));
}

export async function reserveRows(
  metering: Metering,
  quotas: Quota[],
  deptId: number,
  rows: number,
): Promise<Reservation> {
  const budgetAt = Date.now();
  await enforceQuota(metering, quotas, { metricCode, quantity: BigInt(rows) });
  return {
    deptId,
    budgetAt,
    quotaIds: quotas.filter((rule) => rule.period === "month").map((rule) => rule.id),
  };
}

export function releaseRows(metering: Metering, reservation: Reservation, rows: number) {
  return metering.guard.release(
    reservation.quotaIds.map((id) => ({ id, period: "month" })),
    { quantity: BigInt(rows), budgetAt: reservation.budgetAt },
  );
}

// The authorized dataset may grow while queued. Charge only the difference, never a
// second invocation, before publishing the Export Artifact. Retired policies stay retired.
export async function chargeAdditionalRows(
  tx: DatabaseTransaction,
  metering: Metering,
  reservation: Reservation,
  rows: number,
) {
  if (!reservation.quotaIds.length) return;
  const quotas = await tx
    .select({ id: q.id, period: q.period, limit: q.limit })
    .from(q)
    .where(inArray(q.id, reservation.quotaIds));
  await enforceQuota(metering, quotas, {
    metricCode,
    quantity: BigInt(rows),
  });
}
