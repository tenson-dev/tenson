import {
  type Database,
  decryptField,
  encryptField,
  type FieldCryptoKeyRing,
  isCurrentFieldCiphertext,
  schema,
} from "@workspace/db";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";

function credentialContext(recordId: string) {
  return { table: "agent_model_connections", column: "api_key_encrypted", recordId };
}

export function encryptCredential(value: string, id: string, keyRing: FieldCryptoKeyRing) {
  return encryptField(value, keyRing, credentialContext(id));
}

export function decryptCredential(value: string, id: string, keyRing: FieldCryptoKeyRing) {
  // Connections have always used record binding. A User migration may still
  // allow older ciphertext globally, but it cannot authenticate this connection.
  return decryptField(value, { ...keyRing, allowLegacyFormats: false }, credentialContext(id));
}

export async function* rotateModelCredentials(
  db: Database,
  keyRing: FieldCryptoKeyRing,
  options: { afterId?: string; batchSize: number; maxBatches: number; dryRun: boolean },
) {
  const table = schema.agentModelConnections;
  let afterId = options.afterId;
  let scanned = 0;
  let changed = 0;

  for (let batch = 1; batch <= options.maxBatches; batch++) {
    const result = await db.transaction(async (tx) => {
      const query = tx
        .select({ id: table.id, encrypted: table.apiKeyEncrypted })
        .from(table)
        .where(and(isNotNull(table.apiKeyEncrypted), afterId ? gt(table.id, afterId) : undefined))
        .orderBy(table.id)
        .limit(options.batchSize);
      // An administrator can replace a shared key during rotation. Hold the lock
      // through the rewrite and publish the cursor only once this batch commits.
      const rows = await (options.dryRun ? query : query.for("update"));
      const updates = [];
      for (const { id, encrypted } of rows) {
        if (encrypted === null) continue;
        // A current version prefix alone does not authenticate the record binding.
        const plaintext = decryptCredential(encrypted, id, keyRing);
        if (!isCurrentFieldCiphertext(encrypted, keyRing)) {
          updates.push(sql`(${id}, ${encryptCredential(plaintext, id, keyRing)})`);
        }
      }
      if (!options.dryRun && updates.length) {
        await tx
          .update(table)
          .set({ apiKeyEncrypted: sql`rotation.encrypted` })
          .from(sql`(values ${sql.join(updates, sql`, `)}) as rotation(id, encrypted)`)
          .where(eq(table.id, sql`rotation.id`));
      }
      return { count: rows.length, changed: updates.length, lastId: rows.at(-1)?.id };
    });
    if (!result.count && batch === 1) return;
    afterId = result.lastId ?? afterId;
    changed += result.changed;
    scanned += result.count;
    const complete = result.count < options.batchSize;
    yield {
      target: "agent_model_connections",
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
