import {
  type DatabaseTransaction,
  FieldCryptoError,
  type FieldCryptoKeyRing,
  schema,
} from "@workspace/db";
import { asc, gt, inArray, sql } from "drizzle-orm";

import { refreshTotpSecret } from "./mfa-crypto";

export async function findUsersWithEncryptedTotp(
  tx: DatabaseTransaction,
  afterId: string | undefined,
  limit: number,
): Promise<string[]> {
  const totp = schema.sysMfaTotp;
  const rows = await tx
    .select({ userId: totp.userId })
    .from(totp)
    .where(afterId === undefined ? undefined : gt(totp.userId, afterId))
    .orderBy(asc(totp.userId))
    .limit(limit);
  return rows.map((row) => row.userId);
}

export async function rotateTotpSecretsForUsers(
  tx: DatabaseTransaction,
  userIds: readonly string[],
  keyRing: FieldCryptoKeyRing,
  dryRun: boolean,
): Promise<Set<string>> {
  const changed = new Set<string>();
  if (userIds.length === 0) return changed;

  const totp = schema.sysMfaTotp;
  const query = tx
    .select({ userId: totp.userId, secretEncrypted: totp.secretEncrypted })
    .from(totp)
    .where(inArray(totp.userId, [...userIds]));
  const rows = await (dryRun ? query : query.for("update"));

  const updates: Array<{ userId: string; encrypted: string }> = [];
  for (const { userId, secretEncrypted } of rows) {
    try {
      const refreshed = refreshTotpSecret(secretEncrypted, userId, keyRing);
      if (refreshed !== secretEncrypted) {
        updates.push({ userId, encrypted: refreshed });
        changed.add(userId);
      }
    } catch (error) {
      if (!(error instanceof FieldCryptoError)) throw error;
      throw new FieldCryptoError(`User ${userId}: ${error.message}`);
    }
  }

  if (!dryRun && updates.length > 0) {
    const values = sql.join(
      updates.map(({ userId, encrypted }) => sql`(${userId}, ${encrypted})`),
      sql`, `,
    );
    await tx
      .update(totp)
      .set({ secretEncrypted: sql`rotation.encrypted` })
      .from(sql`(values ${values}) as rotation(user_id, encrypted)`)
      .where(sql`${totp.userId} = rotation.user_id`);
  }

  return changed;
}
