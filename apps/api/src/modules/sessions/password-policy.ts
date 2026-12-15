import { type Database, schema } from "@workspace/db";
import { getValidationIssueParams, isValidationKey, validationMessage } from "@workspace/shared";
import {
  MAX_PASSWORD_HISTORY,
  passwordExpiryDaysSetting,
  passwordHistorySetting,
  passwordMinLengthSetting,
  passwordRequireLowercaseSetting,
  passwordRequireSymbolSetting,
  passwordRequireUppercaseSetting,
} from "@workspace/shared/settings";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import type { DatabaseTransaction } from "../authz/service";
import type { SettingsReader } from "../settings/reader";
import { verifyPassword } from "./password";

const users = schema.sysUsers;
const history = schema.sysPasswordHistory;

export const passwordLifecycle = {
  passwordHash: users.passwordHash,
  mustChangePassword: users.mustChangePassword,
  passwordChangedAt: users.passwordChangedAt,
};

export async function passwordChangeRequired(
  settings: SettingsReader,
  ...credentials: Array<{
    passwordHash: string | null;
    mustChangePassword: boolean;
    passwordChangedAt: Date;
  }>
) {
  const passwordCredentials = credentials.filter(({ passwordHash }) => passwordHash !== null);
  if (passwordCredentials.some(({ mustChangePassword }) => mustChangePassword)) return true;
  const days = await settings.get(passwordExpiryDaysSetting);
  return (
    days > 0 &&
    passwordCredentials.some(
      ({ passwordChangedAt }) => Date.now() - passwordChangedAt.getTime() >= days * 86_400_000,
    )
  );
}

export async function loadPasswordRules(
  settings: SettingsReader,
  createSchema: (min: number) => z.ZodString,
) {
  const [min, uppercase, lowercase, symbol] = await Promise.all([
    settings.get(passwordMinLengthSetting),
    settings.get(passwordRequireUppercaseSetting),
    settings.get(passwordRequireLowercaseSetting),
    settings.get(passwordRequireSymbolSetting),
  ]);
  let rules = createSchema(min);
  if (uppercase) rules = rules.regex(/\p{Lu}/u, validationMessage("validation.passwordUppercase"));
  if (lowercase) rules = rules.regex(/\p{Ll}/u, validationMessage("validation.passwordLowercase"));
  if (symbol) rules = rules.regex(/[\p{P}\p{S}]/u, validationMessage("validation.passwordSymbol"));
  return rules;
}

export async function validatePasswordForWrite(
  settings: SettingsReader,
  password: string,
  createSchema: (min: number) => z.ZodString,
): Promise<void> {
  const issue = (await loadPasswordRules(settings, createSchema)).safeParse(password).error
    ?.issues[0];
  if (issue) {
    const key = isValidationKey(issue.message) ? issue.message : "errors.invalidInput";
    throw DomainError.badRequest(key, getValidationIssueParams(issue));
  }
}

export async function passwordMatchesHistory(
  db: Database,
  settings: SettingsReader,
  userId: string,
  currentHash: string | null,
  candidate: string,
) {
  const count = await settings.get(passwordHistorySetting);
  if (count === 0) return false;
  const previous =
    count > 1
      ? await db
          .select({ passwordHash: history.passwordHash })
          .from(history)
          .where(eq(history.userId, userId))
          .orderBy(desc(history.id))
          .limit(count - 1)
      : [];
  for (const hash of [currentHash, ...previous.map((entry) => entry.passwordHash)]) {
    if (await verifyPassword(candidate, hash)) return true;
  }
  return false;
}

export async function writeChangedPassword(
  tx: DatabaseTransaction,
  input: { userId: string; currentHash: string; passwordHash: string; mustChangePassword: boolean },
) {
  const { userId, currentHash, passwordHash, mustChangePassword } = input;
  const now = new Date();
  await tx
    .delete(schema.sysPasswordResetTokens)
    .where(eq(schema.sysPasswordResetTokens.userId, userId));
  await tx.delete(schema.sysMfaChallenges).where(eq(schema.sysMfaChallenges.userId, userId));
  // Every credential change keeps the same bounded history, so raising the
  // configured reuse window can also protect passwords changed before that edit.
  await tx.insert(history).values({ userId, passwordHash: currentHash });
  const overflow = tx
    .select({ id: history.id })
    .from(history)
    .where(eq(history.userId, userId))
    .orderBy(desc(history.id))
    .offset(MAX_PASSWORD_HISTORY - 1);
  await tx.delete(history).where(and(eq(history.userId, userId), inArray(history.id, overflow)));
  await tx
    .update(users)
    .set({
      passwordHash,
      mustChangePassword,
      passwordChangedAt: sql`greatest(clock_timestamp(), ${users.passwordChangedAt} + interval '1 millisecond')`,
      updatedAt: now,
    })
    .where(eq(users.id, userId));
}
