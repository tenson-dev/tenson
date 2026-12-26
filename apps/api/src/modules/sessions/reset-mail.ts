import { createHmac, randomUUID } from "node:crypto";

import { type Database, type DatabaseTransaction, schema } from "@tenson/db";
import type { RegionalPreferences } from "@tenson/shared/i18n";
import { siteNameSetting } from "@tenson/shared/settings";
import { and, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";

import { createApiFormatter, createApiTranslator } from "../../lib/http/i18n";
import type { MailNotificationAdapter } from "../../lib/infra/mail";
import type { SettingsReader } from "../settings/reader";
import { hashToken } from "./store";

const users = schema.sysUsers;
const resetTokens = schema.sysPasswordResetTokens;
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

export interface PasswordResetDelivery {
  id: string;
  userId: string;
  preferences: RegionalPreferences;
}

function recoveryToken(secret: string, id: string): string {
  // Only the opaque request ID reaches the queue. Its payload cannot redeem the
  // credential without the same server secret used by the API.
  return createHmac("sha256", secret).update(`password-reset-delivery:${id}`).digest("base64url");
}

export async function preparePasswordReset(
  db: Database,
  secret: string,
  email: string,
  preferences: RegionalPreferences,
): Promise<PasswordResetDelivery | undefined> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, banned: users.banned })
      .from(users)
      .where(
        and(
          sql`lower(${users.email}) = ${email.trim().toLowerCase()}`,
          isNull(users.deletedAt),
          isNotNull(users.passwordHash),
        ),
      )
      .for("update");
    if (!user || user.banned) return undefined;
    return issuePasswordReset(tx, secret, user.id, preferences);
  });
}

// Both callers hold the User lock through token issuance, as does token consumption.
export async function issuePasswordReset(
  tx: DatabaseTransaction,
  secret: string,
  userId: string,
  preferences: RegionalPreferences,
) {
  const id = randomUUID();
  const now = new Date();
  await tx.insert(resetTokens).values({
    id,
    userId,
    tokenHash: hashToken(secret, "password-reset", recoveryToken(secret, id)),
    createdAt: now,
    expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS),
  });
  return { id, userId, preferences };
}

export function passwordResetUrl(appUrl: string, secret: string, id: string) {
  const url = new URL("/reset-password", appUrl);
  // Fragments keep the credential out of page requests, proxy logs and referrers.
  url.hash = new URLSearchParams({ token: recoveryToken(secret, id) }).toString();
  return url.href;
}

export async function deliverPasswordReset(
  deps: {
    db: Database;
    secret: string;
    appUrl: string;
    settings: SettingsReader;
    mail: MailNotificationAdapter;
  },
  delivery: PasswordResetDelivery,
) {
  const { db, secret, appUrl, settings, mail } = deps;
  const { id, userId, preferences } = delivery;
  const token = recoveryToken(secret, id);
  const [issued] = await db
    .select({
      email: users.email,
      tokenHash: resetTokens.tokenHash,
      createdAt: resetTokens.createdAt,
      expiresAt: resetTokens.expiresAt,
    })
    .from(resetTokens)
    .innerJoin(users, eq(resetTokens.userId, users.id))
    .where(
      and(
        eq(resetTokens.id, id),
        eq(users.id, userId),
        eq(users.banned, false),
        isNull(users.deletedAt),
        gt(resetTokens.expiresAt, sql`clock_timestamp()`),
      ),
    );
  if (!issued) return undefined;
  if (issued.tokenHash !== hashToken(secret, "password-reset", token)) {
    throw new Error("Password reset delivery does not match the configured AUTH_SECRET");
  }
  const t = createApiTranslator(preferences.locale);
  const result = await mail.sendMail({
    to: [issued.email],
    subject: t("mail.resetSubject", { siteName: await settings.get(siteNameSetting) }),
    text: t("mail.resetBody", {
      url: passwordResetUrl(appUrl, secret, id),
      expiresAt: createApiFormatter(preferences).dateTime(issued.expiresAt, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
      timezone: preferences.timezone,
    }),
    sensitiveContent: true,
    context: { purpose: "password-reset", userId, deliveryId: id },
  });
  if (result.delivered) {
    // Keep earlier links valid during retries. A late delivery can only supersede
    // requests older than itself, never a later successful request.
    await db
      .delete(resetTokens)
      .where(and(eq(resetTokens.userId, userId), lt(resetTokens.createdAt, issued.createdAt)));
  }
  return result;
}
