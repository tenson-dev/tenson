import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import {
  type Database,
  decryptField,
  encryptField,
  FieldCryptoError,
  type FieldCryptoKeyRing,
  isCurrentFieldCiphertext,
  schema,
} from "@workspace/db";
import { asc, gt, sql } from "drizzle-orm";

function webhookSecretContext(subscriptionId: number) {
  return {
    table: "sys_webhook_subscriptions",
    column: "secret_encrypted",
    recordId: String(subscriptionId),
  } as const;
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

export function maskWebhookSecret(secret: string): string {
  return `whsec_****${secret.slice(-4)}`;
}

export function encryptWebhookSecret(
  secret: string,
  subscriptionId: number,
  keyRing: FieldCryptoKeyRing,
): string {
  return encryptField(secret, keyRing, webhookSecretContext(subscriptionId));
}

export function decryptWebhookSecret(
  encrypted: string,
  subscriptionId: number,
  keyRing: FieldCryptoKeyRing,
): string {
  return decryptField(encrypted, keyRing, webhookSecretContext(subscriptionId));
}

export function refreshWebhookSecret(
  encrypted: string,
  subscriptionId: number,
  keyRing: FieldCryptoKeyRing,
): string {
  const plaintext = decryptWebhookSecret(encrypted, subscriptionId, keyRing);
  return isCurrentFieldCiphertext(encrypted, keyRing)
    ? encrypted
    : encryptWebhookSecret(plaintext, subscriptionId, keyRing);
}

export async function* rotateWebhookSecrets(
  db: Database,
  keyRing: FieldCryptoKeyRing,
  options: { batchSize: number; maxBatches: number; afterId?: string; dryRun: boolean },
) {
  const table = schema.sysWebhookSubscriptions;
  const parsedAfterId =
    options.afterId && /^\d+$/.test(options.afterId) ? Number(options.afterId) : 0;
  let afterId = Number.isSafeInteger(parsedAfterId) ? parsedAfterId : 0;
  let scanned = 0;
  let changed = 0;

  for (let batch = 1; batch <= options.maxBatches; batch++) {
    const result = await db.transaction(async (tx) => {
      const query = tx
        .select({ id: table.id, secretEncrypted: table.secretEncrypted })
        .from(table)
        .where(gt(table.id, afterId))
        .orderBy(asc(table.id))
        .limit(options.batchSize);
      const rows = await (options.dryRun ? query : query.for("update"));
      const updates: Array<{ id: number; encrypted: string }> = [];

      for (const { id, secretEncrypted } of rows) {
        try {
          const refreshed = refreshWebhookSecret(secretEncrypted, id, keyRing);
          if (refreshed !== secretEncrypted) {
            updates.push({ id, encrypted: refreshed });
          }
        } catch (error) {
          if (!(error instanceof FieldCryptoError)) throw error;
          throw new FieldCryptoError(`Webhook ${id}: ${error.message}`);
        }
      }

      if (!options.dryRun && updates.length > 0) {
        const values = sql.join(
          updates.map(({ id, encrypted }) => sql`(${id}::int, ${encrypted})`),
          sql`, `,
        );
        await tx
          .update(table)
          .set({ secretEncrypted: sql`rotation.encrypted`, updatedAt: new Date() })
          .from(sql`(values ${values}) as rotation(id, encrypted)`)
          .where(sql`${table.id} = rotation.id`);
      }

      return { count: rows.length, changed: updates.length, lastId: rows.at(-1)?.id };
    });

    if (result.count === 0 && batch === 1) return;

    afterId = result.lastId ?? afterId;
    scanned += result.count;
    changed += result.changed;
    const complete = result.count < options.batchSize;
    yield {
      target: "webhooks" as const,
      batch,
      afterId: String(afterId),
      scanned,
      changed,
      unchanged: scanned - changed,
      complete,
      dryRun: options.dryRun,
    };
    if (complete) return;
  }
}

export function signWebhookPayload(
  secret: string,
  timestampSeconds: number,
  rawBody: string,
): string {
  const digest = createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`)
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  signatureHeader: string,
  rawBody: string,
  options?: { nowMs?: number; toleranceSeconds?: number },
): boolean {
  const parts = new Map<string, string>();
  for (const segment of signatureHeader.split(",")) {
    const [k, v] = segment.trim().split("=");
    if (k && v) parts.set(k, v);
  }
  const tsRaw = parts.get("t");
  const sigHex = parts.get("v1");
  if (!tsRaw || !sigHex || !/^\d+$/.test(tsRaw) || !/^[0-9a-f]{64}$/i.test(sigHex)) {
    return false;
  }
  const timestampSeconds = Number(tsRaw);
  const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const tolerance = options?.toleranceSeconds ?? 300;
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) return false;

  const expected = createHmac("sha256", secret).update(`${timestampSeconds}.${rawBody}`).digest();
  const actual = Buffer.from(sigHex, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
