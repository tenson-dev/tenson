import { type Database, schema } from "@workspace/db";
import type { StoredRegionalPreferences } from "@workspace/shared/i18n";
import { and, eq, isNull } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";

export function createMePreferencesService(db: Database) {
  return {
    async update(userId: string, preferences: Partial<StoredRegionalPreferences>) {
      const fields = { locale: schema.sysUsers.locale, timezone: schema.sysUsers.timezone };
      const byUserId = and(eq(schema.sysUsers.id, userId), isNull(schema.sysUsers.deletedAt));
      const diff = await db.transaction(async (tx) => {
        // Serialize partial writes so the Audit Log reflects committed values across devices.
        const [before] = await tx
          .select(fields)
          .from(schema.sysUsers)
          .where(byUserId)
          .for("update");
        if (!before) throw DomainError.notFound("errors.userNotFound");

        const [after] = await tx
          .update(schema.sysUsers)
          .set({ ...preferences, updatedAt: new Date() })
          .where(byUserId)
          .returning(fields);
        return { before, after };
      });
      recordAuditDiff(diff);
    },
  };
}
