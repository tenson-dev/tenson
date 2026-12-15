import { type Database, schema } from "@workspace/db";
import {
  type MfaPolicy,
  mfaPolicySetting,
  mfaRequiredRolesSetting,
  parseMfaRequiredRoles,
} from "@workspace/shared/settings";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";

import { loadAssignedRoles } from "../authz/bindings";
import type { DatabaseTransaction } from "../authz/service";
import type { SettingsReader } from "../settings/reader";
import type { MfaMethod } from "./mfa-schema";

type DbSource = Database | DatabaseTransaction;

export interface EvaluatedMfaPolicy {
  policy: MfaPolicy;
  required: boolean;
}

export async function evaluateMfaPolicy(
  db: DbSource,
  settings: SettingsReader,
  userId: string,
): Promise<EvaluatedMfaPolicy> {
  const policy = await settings.get(mfaPolicySetting);
  if (policy === "off" || policy === "optional") return { policy, required: false };
  if (policy === "required_all") return { policy, required: true };

  const requiredRoles = parseMfaRequiredRoles(await settings.get(mfaRequiredRolesSetting));
  if (requiredRoles.size === 0) return { policy, required: false };

  const assignedRoles = await loadAssignedRoles(db, [userId]);

  return {
    policy,
    required: assignedRoles.some(
      ({ status, code }) => status === "active" && requiredRoles.has(code.toLowerCase()),
    ),
  };
}

export async function getUserMfaSummary(db: DbSource, userId: string) {
  const [totpRows, passkeys, unusedRecoveryCount] = await Promise.all([
    db
      .select({ verifiedAt: schema.sysMfaTotp.verifiedAt })
      .from(schema.sysMfaTotp)
      .where(and(eq(schema.sysMfaTotp.userId, userId), isNotNull(schema.sysMfaTotp.verifiedAt))),
    db
      .select({
        id: schema.sysMfaWebauthnCredentials.id,
        name: schema.sysMfaWebauthnCredentials.name,
        deviceType: schema.sysMfaWebauthnCredentials.deviceType,
        backedUp: schema.sysMfaWebauthnCredentials.backedUp,
        transports: schema.sysMfaWebauthnCredentials.transports,
        createdAt: schema.sysMfaWebauthnCredentials.createdAt,
        lastUsedAt: schema.sysMfaWebauthnCredentials.lastUsedAt,
      })
      .from(schema.sysMfaWebauthnCredentials)
      .where(eq(schema.sysMfaWebauthnCredentials.userId, userId))
      .orderBy(asc(schema.sysMfaWebauthnCredentials.createdAt)),
    db.$count(
      schema.sysMfaRecoveryCodes,
      and(eq(schema.sysMfaRecoveryCodes.userId, userId), isNull(schema.sysMfaRecoveryCodes.usedAt)),
    ),
  ]);

  const totpVerifiedAt = totpRows[0]?.verifiedAt ?? null;
  const totpEnabled = totpVerifiedAt !== null;
  const enrolled = totpEnabled || passkeys.length > 0;
  const methods: MfaMethod[] = [];
  if (totpEnabled) methods.push("totp");
  if (passkeys.length > 0) methods.push("webauthn");
  if (enrolled && unusedRecoveryCount > 0) methods.push("recovery_code");

  return {
    totpEnabled,
    totpVerifiedAt,
    passkeys,
    recoveryCodesRemaining: unusedRecoveryCount,
    enrolled,
    methods,
  };
}

export async function isMfaSetupRequired(
  db: DbSource,
  settings: SettingsReader,
  userIds: readonly string[],
): Promise<boolean> {
  const policy = await settings.get(mfaPolicySetting);
  if (policy === "off" || policy === "optional") return false;

  for (const userId of userIds) {
    const [{ required }, summary] = await Promise.all([
      evaluateMfaPolicy(db, settings, userId),
      getUserMfaSummary(db, userId),
    ]);
    if (required && !summary.enrolled) return true;
  }
  return false;
}
