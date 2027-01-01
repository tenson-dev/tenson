import {
  type Database,
  decryptField,
  encryptField,
  type FieldCryptoKeyRing,
  isCurrentFieldCiphertext,
  schema,
} from "@tenson/db";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";

import { payloadContext } from "./worker";

export async function* rotateNotificationPayloads(
  db: Database,
  keyRing: FieldCryptoKeyRing,
  options: { afterId?: string; batchSize: number; maxBatches: number; dryRun: boolean },
) {
  const d = schema.sysNotificationDeliveries;
  let afterId = options.afterId;
  let scanned = 0;
  let changed = 0;
  for (let batch = 1; batch <= options.maxBatches; batch++) {
    const result = await db.transaction(async (tx) => {
      const query = tx
        .select({ id: d.id, encrypted: d.payloadEncrypted })
        .from(d)
        .where(and(isNotNull(d.payloadEncrypted), afterId ? gt(d.id, afterId) : undefined))
        .orderBy(d.id)
        .limit(options.batchSize);
      // 投递成功或取消会擦除密文，批次内锁行避免把已清空的载荷写回。
      const rows = await (options.dryRun ? query : query.for("update"));
      const updates = [];
      for (const { id, encrypted } of rows) {
        const context = payloadContext(id);
        const payload = decryptField(encrypted!, keyRing, context);
        if (!isCurrentFieldCiphertext(encrypted!, keyRing)) {
          updates.push(sql`(${id}, ${encryptField(payload, keyRing, context)})`);
        }
      }
      if (!options.dryRun && updates.length) {
        await tx
          .update(d)
          .set({ payloadEncrypted: sql`rotation.encrypted` })
          .from(sql`(values ${sql.join(updates, sql`, `)}) as rotation(id, encrypted)`)
          .where(eq(d.id, sql`rotation.id`));
      }
      return { count: rows.length, changed: updates.length, lastId: rows.at(-1)?.id };
    });
    if (!result.count && batch === 1) return;
    afterId = result.lastId ?? afterId;
    scanned += result.count;
    changed += result.changed;
    const complete = result.count < options.batchSize;
    yield {
      target: "sys_notification_deliveries",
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
