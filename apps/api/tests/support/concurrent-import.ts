import { sql } from "drizzle-orm";

import type { DatabaseTransaction } from "../../src/modules/authz/service";
import { type ApiTestHarness, waitForCondition } from "./harness";

export async function commitDuringImport(
  harness: ApiTestHarness,
  change: (tx: DatabaseTransaction) => Promise<void>,
  submit: () => Promise<Response>,
) {
  const { pending } = await harness.db.transaction(async (tx) => {
    // The importer initially reads the old committed state. Release the concurrent writer only after
    // PostgreSQL confirms that the import is waiting for its row lock or unique constraint.
    await change(tx);
    const writer = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    const pending = submit();
    await waitForCondition(async () => {
      const blocked = await harness.pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
        [writer.rows[0]!.pid],
      );
      return blocked.rows.length > 0;
    }, 10_000);
    return { pending };
  });
  return pending;
}
