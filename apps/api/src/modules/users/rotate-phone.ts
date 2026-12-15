import { type Database, FieldCryptoError, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { and, asc, gt, isNotNull, sql } from "drizzle-orm";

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
      const query = tx
        .select({
          id: users.id,
          encrypted: sql<string>`${users.phoneEncrypted}`,
          hash: users.phoneHash,
        })
        .from(users)
        .where(
          and(
            isNotNull(users.phoneEncrypted),
            afterId === undefined ? undefined : gt(users.id, afterId),
          ),
        )
        .orderBy(asc(users.id))
        .limit(options.batchSize);
      // Lock the whole batch until both columns are written. Skipping a lock would advance the
      // cursor past an unprocessed User, and a concurrent profile change could otherwise be lost.
      const rows = await (options.dryRun ? query : query.for("update"));
      const changes = rows.flatMap(({ id, encrypted, hash }) => {
        try {
          const updated = phone.refresh(id, encrypted);
          return encrypted === updated.encrypted && hash === updated.hash
            ? []
            : [{ id, ...updated }];
        } catch (error) {
          if (!(error instanceof FieldCryptoError)) throw error;
          throw new FieldCryptoError(`User ${id}: ${error.message}`);
        }
      });

      if (!options.dryRun && changes.length) {
        const values = sql.join(
          changes.map(({ id, encrypted, hash }) => sql`(${id}, ${encrypted}, ${hash})`),
          sql`, `,
        );
        await tx
          .update(users)
          .set({ phoneEncrypted: sql`rotation.encrypted`, phoneHash: sql`rotation.hash` })
          .from(sql`(values ${values}) as rotation(id, encrypted, hash)`)
          .where(sql`${users.id} = rotation.id`);
      }

      return { count: rows.length, changed: changes.length, lastId: rows.at(-1)?.id };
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
