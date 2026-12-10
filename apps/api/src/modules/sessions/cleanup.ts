import { type Database, schema } from "@workspace/db";
import { and, eq, gt, inArray, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";

const DEFAULT_BATCH_SIZE = 1_000;

export const cleanupExpiredAuthRecordsPayloadSchema = z.strictObject({
  batchSize: z.number().int().min(1).max(20_000).optional(),
  maxDeletePerTable: z.number().int().positive().optional(),
  dryRun: z.boolean().default(false),
});

const sessions = schema.sysSessions;
const childSession = alias(sessions, "child_session");
const passwordResetTokens = schema.sysPasswordResetTokens;
const expiredSession = lte(sessions.expiresAt, sql`now()`);
const expiredPasswordResetToken = lte(passwordResetTokens.expiresAt, sql`now()`);

function childSessions(db: Pick<Database, "select">, activeOnly = false) {
  return db
    .select({ id: childSession.id })
    .from(childSession)
    .where(
      and(
        eq(childSession.impersonatorSessionId, sessions.id),
        activeOnly ? gt(childSession.expiresAt, sql`now()`) : undefined,
      ),
    );
}

async function deleteExpiredSessions(db: Database, limit: number, signal: AbortSignal) {
  return db.transaction(async (tx) => {
    // Select leaves so the foreign key cannot cascade beyond the batch or delete a live Session.
    const eligible = and(expiredSession, notExists(childSessions(tx)));
    const batch = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eligible)
      .orderBy(sessions.expiresAt, sessions.id)
      .limit(limit)
      .for("update", { skipLocked: true });
    signal.throwIfAborted();
    if (batch.length === 0) return 0;

    // Check again under the parent row locks. A child can commit between the SELECT snapshot
    // and lock acquisition, and a later insert must wait for the locks to be released.
    const result = await tx.delete(sessions).where(
      and(
        eligible,
        inArray(
          sessions.id,
          batch.map(({ id }) => id),
        ),
      ),
    );
    signal.throwIfAborted();
    return result.rowCount ?? 0;
  });
}

async function deleteExpiredPasswordResetTokens(db: Database, limit: number) {
  const batch = db
    .select({ id: passwordResetTokens.id })
    .from(passwordResetTokens)
    .where(expiredPasswordResetToken)
    .orderBy(passwordResetTokens.expiresAt, passwordResetTokens.id)
    .limit(limit)
    .for("update", { skipLocked: true });
  const result = await db.delete(passwordResetTokens).where(inArray(passwordResetTokens.id, batch));
  return result.rowCount ?? 0;
}

export async function executeExpiredAuthRecordsCleanup({
  db,
  payload: { batchSize = DEFAULT_BATCH_SIZE, maxDeletePerTable = Infinity, dryRun },
  signal,
  registerTimeoutSummary,
}: {
  db: Database;
  payload: z.output<typeof cleanupExpiredAuthRecordsPayloadSchema>;
  signal: AbortSignal;
  registerTimeoutSummary: (formatProgress: () => string) => void;
}): Promise<{ summary: string }> {
  const tables = [
    {
      label: "会话",
      count: 0,
      // Impersonation cannot be nested. An expired parent becomes eligible after its expired
      // children are removed, so only live children exclude it from the preview.
      preview: () => db.$count(sessions, and(expiredSession, notExists(childSessions(db, true)))),
      deleteBatch: (limit: number) => deleteExpiredSessions(db, limit, signal),
    },
    {
      label: "密码重置令牌",
      count: 0,
      preview: () => db.$count(passwordResetTokens, expiredPasswordResetToken),
      deleteBatch: (limit: number) => deleteExpiredPasswordResetTokens(db, limit),
    },
  ];
  const formatSummary = (title: string) =>
    [
      `${dryRun ? "[dryRun] " : ""}${title}`,
      ...tables.map(({ label, count }) => `${label}：${dryRun ? "待清理" : "删除"} ${count} 条`),
    ].join("\n");
  registerTimeoutSummary(() =>
    formatSummary("截至超时已确认的分表进度。已开始的短语句可能在超时后完成。"),
  );

  for (const table of tables) {
    signal.throwIfAborted();
    if (dryRun) {
      table.count = await table.preview();
      continue;
    }
    while (table.count < maxDeletePerTable) {
      signal.throwIfAborted();
      const limit = Math.min(batchSize, maxDeletePerTable - table.count);
      const deleted = await table.deleteBatch(limit);
      table.count += deleted;
      // An expired parent can become a leaf even when the preceding batch was smaller than limit.
      if (deleted === 0) break;
    }
  }
  signal.throwIfAborted();
  return { summary: formatSummary("过期认证记录清理完成") };
}
