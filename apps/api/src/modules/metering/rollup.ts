import { type Database, schema } from "@tenson/db";
import { sql } from "drizzle-orm";

// Claim and aggregate in a single statement. Late arrivals use the original UTC day;
// a failed transaction leaves both the pending index and the totals unchanged.
export async function rollupUsage(db: Database, signal: AbortSignal) {
  const batchSize = 5000;
  let total = 0;
  for (;;) {
    signal.throwIfAborted();
    const result = await db.execute<{ processed: number }>(sql`
      WITH pending AS (
        UPDATE ${schema.usageEvents} SET rolled_up_at = now() WHERE id IN (
          SELECT id FROM ${schema.usageEvents} WHERE rolled_up_at IS NULL
          ORDER BY id LIMIT ${batchSize} FOR UPDATE SKIP LOCKED
        ) RETURNING (occurred_at AT TIME ZONE 'UTC')::date AS day, metric_code, dept_id, user_id, quantity, cost_micro_usd, estimated_cost_micro_usd
      ), aggregated AS (
        INSERT INTO ${schema.usageDailyRollups} AS r (day, metric_code, dept_id, user_id, quantity, cost_micro_usd, estimated_cost_micro_usd)
        SELECT day, metric_code, dept_id, user_id, sum(quantity), sum(cost_micro_usd), sum(estimated_cost_micro_usd)
        FROM pending GROUP BY 1,2,3,4 ORDER BY 1,2,3,4
        ON CONFLICT (metric_code, day, dept_id, user_id) DO UPDATE SET
          quantity = r.quantity + excluded.quantity, cost_micro_usd = r.cost_micro_usd + excluded.cost_micro_usd,
          estimated_cost_micro_usd = r.estimated_cost_micro_usd + excluded.estimated_cost_micro_usd
      ) SELECT count(*)::int AS processed FROM pending`);
    const processed = result.rows[0]!.processed;
    total += processed;
    if (processed < batchSize) return total;
  }
}
