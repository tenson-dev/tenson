import { type Database, FieldCryptoError, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { and, asc, gt, isNotNull, or, sql } from "drizzle-orm";

import { hasEncryptedTotpCondition, rotateTotpSecretsForUsers } from "../sessions/rotate-mfa";
import { createUserPhoneField } from "./schema";

export async function* rotateUserPhones(
  db: Database,
  keyRing: FieldCryptoKeyRing,
  options: { afterId?: string; batchSize: number; maxBatches: number; dryRun: boolean },
) {
  const phone = createUserPhoneField(keyRing);
  const users = schema.sysUsers;
  let afterId = options.afterId;
  let scanned = 0;
  let changed = 0;

  for (let batch = 1; batch <= options.maxBatches; batch++) {
    const result = await db.transaction(async (tx) => {
      // Let PostgreSQL evaluate the candidate union, ordering, limit, and cursor under a single
      // database collation so mixed-case legacy User IDs never get skipped across batch boundaries.
      const userQuery = tx
        .select({
          id: users.id,
          phoneEncrypted: users.phoneEncrypted,
          phoneHash: users.phoneHash,
        })
        .from(users)
        .where(
          and(
            or(isNotNull(users.phoneEncrypted), hasEncryptedTotpCondition(tx, users.id)),
            afterId === undefined ? undefined : gt(users.id, afterId),
          ),
        )
        .orderBy(asc(users.id))
        .limit(options.batchSize);
      const rows = await (options.dryRun ? userQuery : userQuery.for("update"));

      if (rows.length === 0) {
        return { count: 0, changed: 0, lastId: undefined };
      }

      const phoneChanges: Array<{ id: string; encrypted: string; hash: string }> = [];
      const changedUserIds = new Set<string>();

      for (const { id, phoneEncrypted, phoneHash } of rows) {
        if (phoneEncrypted === null) continue;
        try {
          const updated = phone.refresh(id, phoneEncrypted);
          if (phoneEncrypted !== updated.encrypted || phoneHash !== updated.hash) {
            phoneChanges.push({ id, ...updated });
            changedUserIds.add(id);
          }
        } catch (error) {
          if (!(error instanceof FieldCryptoError)) throw error;
          throw new FieldCryptoError(`User ${id}: ${error.message}`);
        }
      }

      if (!options.dryRun && phoneChanges.length > 0) {
        const values = sql.join(
          phoneChanges.map(({ id, encrypted, hash }) => sql`(${id}, ${encrypted}, ${hash})`),
          sql`, `,
        );
        await tx
          .update(users)
          .set({ phoneEncrypted: sql`rotation.encrypted`, phoneHash: sql`rotation.hash` })
          .from(sql`(values ${values}) as rotation(id, encrypted, hash)`)
          .where(sql`${users.id} = rotation.id`);
      }

      const batchIds = rows.map((row) => row.id);
      const totpChangedIds = await rotateTotpSecretsForUsers(tx, batchIds, keyRing, options.dryRun);
      for (const id of totpChangedIds) changedUserIds.add(id);

      return { count: rows.length, changed: changedUserIds.size, lastId: rows.at(-1)?.id };
    });

    afterId = result.lastId ?? afterId;
    scanned += result.count;
    changed += result.changed;
    const complete = result.count < options.batchSize;
    // The cursor is published only after commit, so a stopped run can replay its last batch safely.
    yield {
      batch,
      afterId,
      scanned,
      changed,
      unchanged: scanned - changed,
      complete,
      dryRun: options.dryRun,
    };
    if (complete) return;
  }
}
