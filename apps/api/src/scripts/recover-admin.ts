import { createDb, createDbPool, schema } from "@tenson/db";
import { and, eq, isNull, isNotNull } from "drizzle-orm";

import { loadAndParseApiEnv } from "../env";
import { findActiveSuperAdminUserIds } from "../modules/authz/bindings";
import { passwordResetUrl, issuePasswordReset } from "../modules/sessions/reset-mail";

// Keep recovery out of the HTTP API and refuse to write a credential to redirected logs.
if (!process.stdout.isTTY) throw new Error("Use a private interactive terminal.");
const username = process.argv[2]?.trim().toLowerCase();
if (!username) throw new Error("Specify the Super Admin username.");
const env = loadAndParseApiEnv();
const pool = createDbPool(env.DATABASE_URL, env.dbPool);
try {
  const db = createDb(pool);
  const users = schema.sysUsers;
  const delivery = await db.transaction(async (tx) => {
    const [admin] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.username, username),
          isNull(users.deletedAt),
          eq(users.banned, false),
          isNotNull(users.passwordHash),
        ),
      )
      .for("update");
    if (!admin || !(await findActiveSuperAdminUserIds(tx, [admin.id])).has(admin.id))
      throw new Error("No active Super Admin with a local password for this username.");
    return issuePasswordReset(tx, env.AUTH_SECRET, admin.id, { locale: "zh-CN", timezone: "UTC" });
  });
  process.stdout.write(passwordResetUrl(env.APP_URL, env.AUTH_SECRET, delivery.id) + "\n");
} finally {
  await pool.end();
}
