import { type Database, type DatabaseTransaction, schema } from "@workspace/db";
import type { Quota } from "@workspace/metering";
import { type AuthzSnapshot, EXPORT_JOB_STATUSES } from "@workspace/shared";
import { inArray, sql } from "drizzle-orm";

import { logger } from "../../lib/observability";
import { enforceQuota, type Metering, quotaFilter } from "../metering/policies";

const q = schema.usageQuotas;
const metricCode = "export.rows";
type Reservation = NonNullable<schema.ExportJobRow["quotaReservation"]>;
type ExportOwner = Pick<AuthzSnapshot, "userId" | "deptId">;

// The same UPDATE that starts the attempt must discard a refunded reservation on manual
// retry. BullMQ retries of a still-processing job keep the original debit.
const jobs = schema.sysExportJobs;
export const reservationForAttempt = sql`CASE WHEN ${jobs.status} = ${EXPORT_JOB_STATUSES.FAILED}
  THEN NULL ELSE ${jobs.quotaReservation} END`;

export function exportQuotas(db: Database | DatabaseTransaction, actor: ExportOwner) {
  return db
    .select({ id: q.id, period: q.period, limit: q.limit })
    .from(q)
    .where(quotaFilter({ ...actor, metricCode }));
}

export async function withRowReservation(
  metering: Metering | undefined,
  quotas: Quota[],
  deptId: number,
  rows: number,
  accept: (reservation?: Reservation) => Promise<schema.ExportJobRow>,
) {
  if (!metering) return accept();
  const budgetAt = Date.now();
  await enforceQuota(metering, quotas, { metricCode, quantity: BigInt(rows) });
  const reservation = {
    deptId,
    budgetAt,
    quotaIds: quotas.filter((rule) => rule.period === "month").map((rule) => rule.id),
  };
  try {
    return await accept(reservation);
  } catch (error) {
    await releaseRows(metering, reservation, rows).catch((err) => {
      logger.warn({ err, scope: "exports" }, "Could not release export quota");
    });
    throw error;
  }
}

function releaseRows(metering: Metering, reservation: Reservation, rows: number) {
  return metering.guard.release(
    reservation.quotaIds.map((id) => ({ id, period: "month" })),
    { quantity: BigInt(rows), budgetAt: reservation.budgetAt },
  );
}

export async function refundFailedExport(
  metering: Metering | undefined,
  { quotaReservation, totalRows }: Pick<schema.ExportJobRow, "quotaReservation" | "totalRows">,
) {
  if (metering && quotaReservation) await releaseRows(metering, quotaReservation, totalRows);
}

export function exportJobSettlement(
  metering: Metering | undefined,
  job: schema.ExportJobRow,
  actor: ExportOwner,
) {
  const { quotaReservation: reservation, totalRows: estimated } = job;
  return {
    // A denial must roll back both the Export Artifact and the completed job.
    async beforeCommit(tx: DatabaseTransaction, totalRows: number) {
      if (!metering) return;
      if (!reservation) {
        await enforceQuota(metering, await exportQuotas(tx, actor), {
          metricCode,
          quantity: BigInt(totalRows),
        });
        return;
      }
      // Growth only consumes additional rows from surviving monthly policies, never another call.
      if (totalRows <= estimated || !reservation.quotaIds.length) return;
      const quotas = await tx
        .select({ id: q.id, period: q.period, limit: q.limit })
        .from(q)
        .where(inArray(q.id, reservation.quotaIds));
      await enforceQuota(metering, quotas, { metricCode, quantity: BigInt(totalRows - estimated) });
    },
    // Until publication commits, another attempt still owns the full reservation.
    async afterCommit(totalRows: number) {
      if (!metering) return;
      metering.record({
        metricCode,
        quantity: BigInt(totalRows),
        userId: job.createdBy,
        deptId: reservation?.deptId ?? actor.deptId,
        idempotencyKey: `export:job:${job.id}`,
        metadata: { exportJobId: job.id, bizType: job.bizType },
      });
      if (reservation && totalRows < estimated)
        await releaseRows(metering, reservation, estimated - totalRows);
    },
  };
}
