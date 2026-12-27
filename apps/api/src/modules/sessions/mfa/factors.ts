import { randomUUID } from "node:crypto";

import { schema } from "@tenson/db";
import { ERROR_CODES } from "@tenson/shared";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { recordCommittedAuditDiff } from "../../../middlewares/audit";
import type { DatabaseTransaction } from "../../authz/service";
import {
  type PersonalSession,
  requireRecentSso,
  verifySensitiveCredential,
} from "../reauthentication";
import { hashToken, MFA_CHALLENGE_TTL_MS, sessionUser } from "../store";
import {
  buildTotpUri,
  createPasskeyRegistrationOptions,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyPasskeyRegistration,
  verifyTotpCode,
  type WebAuthnRpConfig,
} from "./crypto";
import type { MfaServiceOptions } from "./options";
import { evaluateMfaPolicy, getUserMfaSummary } from "./policy";
import type { passkeyRegistrationVerifyBodySchema } from "./schema";
import { registrationResponseSchema } from "./webauthn";

const users = schema.sysUsers;
const totpTable = schema.sysMfaTotp;
const passkeysTable = schema.sysMfaWebauthnCredentials;
const recoveryCodesTable = schema.sysMfaRecoveryCodes;
const challengesTable = schema.sysMfaChallenges;

function expiredActorSession() {
  return new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.sessionExpired");
}

function toPasskeyDto(row: {
  id: string;
  name: string;
  deviceType: string;
  backedUp: boolean;
  transports: string[] | null;
  createdAt: Date;
  lastUsedAt: Date | null;
}) {
  return {
    id: row.id,
    name: row.name,
    deviceType: row.deviceType as "singleDevice" | "multiDevice",
    backedUp: row.backedUp,
    transports: row.transports,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  };
}

export function createMfaFactors(
  {
    db,
    authSecret,
    fieldCryptoKeyRing,
    settings,
  }: Pick<MfaServiceOptions, "db" | "authSecret" | "fieldCryptoKeyRing" | "settings">,
  rp: WebAuthnRpConfig,
) {
  async function lockActiveUser(
    tx: DatabaseTransaction,
    userId: string,
    expectedPasswordHash?: string | null,
  ) {
    const [user] = await tx
      .select({
        ...sessionUser,
        passwordHash: users.passwordHash,
        banned: users.banned,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!user || user.banned || user.deletedAt !== null) throw expiredActorSession();
    if (expectedPasswordHash !== undefined && user.passwordHash !== expectedPasswordHash) {
      throw DomainError.badRequest("errors.currentPasswordInvalid");
    }
    return user;
  }

  async function lockReauthenticatedUser(
    tx: DatabaseTransaction,
    actor: PersonalSession,
    passwordHash: string | null,
  ) {
    const user = await lockActiveUser(tx, actor.userId, passwordHash);
    if (passwordHash === null) await requireRecentSso(tx, actor);
    return user;
  }

  async function insertRecoveryCodes(tx: DatabaseTransaction, userId: string): Promise<string[]> {
    const codes = generateRecoveryCodes();
    await tx.delete(recoveryCodesTable).where(eq(recoveryCodesTable.userId, userId));
    await tx.insert(recoveryCodesTable).values(
      codes.map((code) => ({
        userId,
        codeHash: hashRecoveryCode(authSecret, userId, code),
      })),
    );
    return codes;
  }

  async function ensureRecoveryCodesOnFirstFactor(
    tx: DatabaseTransaction,
    userId: string,
  ): Promise<string[] | null> {
    const existingCount = await tx.$count(
      recoveryCodesTable,
      and(eq(recoveryCodesTable.userId, userId), isNull(recoveryCodesTable.usedAt)),
    );
    if (existingCount > 0) return null;
    return insertRecoveryCodes(tx, userId);
  }

  return {
    async getOwnMfaStatus(userId: string) {
      const [{ policy, required }, summary] = await Promise.all([
        evaluateMfaPolicy(db, settings, userId),
        getUserMfaSummary(db, userId),
      ]);
      return {
        policy,
        mfaRequired: required,
        mfaEnabled: summary.enrolled,
        totp: {
          enabled: summary.totpEnabled,
          verifiedAt: summary.totpVerifiedAt ? summary.totpVerifiedAt.toISOString() : null,
        },
        passkeys: summary.passkeys.map(toPasskeyDto),
        recoveryCodesRemaining: summary.recoveryCodesRemaining,
      };
    },

    async startTotpSetup(actor: PersonalSession, currentPassword: string | undefined) {
      const { userId } = actor;
      const { policy } = await evaluateMfaPolicy(db, settings, userId);
      if (policy === "off") throw DomainError.forbidden("errors.mfaDisabledByPolicy");
      const passwordHash = await verifySensitiveCredential(db, actor, currentPassword);

      const secret = generateTotpSecret();
      const secretEncrypted = encryptTotpSecret(secret, userId, fieldCryptoKeyRing);

      const user = await db.transaction(async (tx) => {
        const locked = await lockReauthenticatedUser(tx, actor, passwordHash);
        const [existing] = await tx
          .select({ verifiedAt: totpTable.verifiedAt })
          .from(totpTable)
          .where(eq(totpTable.userId, userId));
        if (existing?.verifiedAt) {
          throw DomainError.conflict("errors.mfaTotpAlreadyEnabled");
        }
        const now = new Date();
        await tx
          .insert(totpTable)
          .values({
            userId,
            secretEncrypted,
            verifiedAt: null,
            lastUsedCounter: null,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: totpTable.userId,
            set: { secretEncrypted, verifiedAt: null, lastUsedCounter: null, updatedAt: now },
          });
        return locked;
      });

      const accountName = user.email || user.username;
      return {
        secret,
        otpauthUri: buildTotpUri(secret, accountName, rp.rpName),
        issuer: rp.rpName,
        accountName,
      };
    },

    async verifyTotpSetup(userId: string, code: string) {
      const { policy } = await evaluateMfaPolicy(db, settings, userId);
      if (policy === "off") throw DomainError.forbidden("errors.mfaDisabledByPolicy");

      const recoveryCodes = await db.transaction(async (tx) => {
        await lockActiveUser(tx, userId);
        const [pending] = await tx
          .select({
            secretEncrypted: totpTable.secretEncrypted,
            verifiedAt: totpTable.verifiedAt,
          })
          .from(totpTable)
          .where(eq(totpTable.userId, userId))
          .for("update");
        if (!pending) throw DomainError.badRequest("errors.mfaTotpNotPending");
        if (pending.verifiedAt) throw DomainError.conflict("errors.mfaTotpAlreadyEnabled");

        const secret = decryptTotpSecret(pending.secretEncrypted, userId, fieldCryptoKeyRing);
        const check = verifyTotpCode(secret, code);
        if (!check.valid) throw DomainError.badRequest("errors.mfaCodeInvalid");

        const now = new Date();
        await tx
          .update(totpTable)
          .set({ verifiedAt: now, lastUsedCounter: check.counter, updatedAt: now })
          .where(eq(totpTable.userId, userId));

        return ensureRecoveryCodesOnFirstFactor(tx, userId);
      });

      await recordCommittedAuditDiff({
        meta: { factor: "totp", enabled: true, recoveryCodesGenerated: recoveryCodes !== null },
      });
      return { enabled: true as const, recoveryCodes };
    },

    async disableTotp(actor: PersonalSession, currentPassword: string | undefined) {
      const { userId } = actor;
      const passwordHash = await verifySensitiveCredential(db, actor, currentPassword);

      await db.transaction(async (tx) => {
        await lockReauthenticatedUser(tx, actor, passwordHash);
        const [{ required }, summary] = await Promise.all([
          evaluateMfaPolicy(tx, settings, userId),
          getUserMfaSummary(tx, userId),
        ]);
        if (!summary.totpEnabled) throw DomainError.badRequest("errors.mfaNotEnrolled");
        if (required && summary.passkeys.length === 0) {
          throw DomainError.badRequest("errors.mfaPolicyRequiresFactor");
        }

        await tx.delete(totpTable).where(eq(totpTable.userId, userId));
        if (summary.passkeys.length === 0) {
          await tx.delete(recoveryCodesTable).where(eq(recoveryCodesTable.userId, userId));
        }
      });

      await recordCommittedAuditDiff({ meta: { factor: "totp", enabled: false } });
      return { disabled: true as const };
    },

    async startPasskeyRegistration(actor: PersonalSession, currentPassword: string | undefined) {
      const { userId } = actor;
      const { policy } = await evaluateMfaPolicy(db, settings, userId);
      if (policy === "off") throw DomainError.forbidden("errors.mfaDisabledByPolicy");
      const passwordHash = await verifySensitiveCredential(db, actor, currentPassword);

      const [user] = await db
        .select({
          id: users.id,
          username: users.username,
          name: users.name,
          banned: users.banned,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, userId));
      if (!user || user.banned || user.deletedAt !== null) throw expiredActorSession();

      const existing = await db
        .select({
          credentialId: passkeysTable.credentialId,
          publicKey: passkeysTable.publicKey,
          counter: passkeysTable.counter,
          transports: passkeysTable.transports,
        })
        .from(passkeysTable)
        .where(eq(passkeysTable.userId, userId));

      const regOptions = await createPasskeyRegistrationOptions(rp, user, existing);
      const challengeId = randomUUID();
      const expiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_MS);

      await db.transaction(async (tx) => {
        await lockReauthenticatedUser(tx, actor, passwordHash);
        await tx.insert(challengesTable).values({
          id: challengeId,
          userId,
          purpose: "webauthn_register",
          tokenHash: hashToken(authSecret, "mfa-challenge", challengeId),
          webauthnChallenge: regOptions.challenge,
          expiresAt,
        });
      });
      return {
        challengeId,
        options: regOptions as unknown as Record<string, unknown>,
      };
    },

    async verifyPasskeyRegistration(
      userId: string,
      input: z.output<typeof passkeyRegistrationVerifyBodySchema>,
    ) {
      const { policy } = await evaluateMfaPolicy(db, settings, userId);
      if (policy === "off") throw DomainError.forbidden("errors.mfaDisabledByPolicy");

      const [pending] = await db
        .select({
          id: challengesTable.id,
          webauthnChallenge: challengesTable.webauthnChallenge,
        })
        .from(challengesTable)
        .where(
          and(
            eq(challengesTable.id, input.challengeId),
            eq(challengesTable.userId, userId),
            eq(challengesTable.purpose, "webauthn_register"),
            gt(challengesTable.expiresAt, sql`clock_timestamp()`),
          ),
        );
      if (!pending?.webauthnChallenge) {
        throw DomainError.badRequest("errors.mfaChallengeInvalid");
      }

      const response = registrationResponseSchema.safeParse(input.response);
      if (!response.success) throw DomainError.badRequest("errors.mfaPasskeyInvalid");
      const verified = await verifyPasskeyRegistration(
        rp,
        pending.webauthnChallenge,
        response.data,
      );
      if (!verified) throw DomainError.badRequest("errors.mfaPasskeyInvalid");

      const result = await db.transaction(async (tx) => {
        await lockActiveUser(tx, userId);
        const [consumed] = await tx
          .delete(challengesTable)
          .where(
            and(
              eq(challengesTable.id, pending.id),
              eq(challengesTable.userId, userId),
              eq(challengesTable.purpose, "webauthn_register"),
              gt(challengesTable.expiresAt, sql`clock_timestamp()`),
            ),
          )
          .returning({ id: challengesTable.id });
        if (!consumed) throw DomainError.badRequest("errors.mfaChallengeInvalid");

        const [inserted] = await tx
          .insert(passkeysTable)
          .values({
            id: randomUUID(),
            userId,
            credentialId: verified.credentialId,
            publicKey: verified.publicKey,
            counter: verified.counter,
            transports: verified.transports,
            deviceType: verified.deviceType,
            backedUp: verified.backedUp,
            name: input.name.trim(),
          })
          .returning();

        const recoveryCodes = await ensureRecoveryCodesOnFirstFactor(tx, userId);
        return { passkey: toPasskeyDto(inserted!), recoveryCodes };
      });

      await recordCommittedAuditDiff({
        meta: {
          factor: "webauthn",
          passkeyId: result.passkey.id,
          name: result.passkey.name,
          recoveryCodesGenerated: result.recoveryCodes !== null,
        },
      });
      return result;
    },

    async renamePasskey(userId: string, passkeyId: string, name: string) {
      const [updated] = await db
        .update(passkeysTable)
        .set({ name: name.trim(), updatedAt: new Date() })
        .where(and(eq(passkeysTable.id, passkeyId), eq(passkeysTable.userId, userId)))
        .returning();
      if (!updated) throw DomainError.notFound("errors.mfaPasskeyNotFound");
      await recordCommittedAuditDiff({ meta: { passkeyId, name: updated.name } });
      return toPasskeyDto(updated);
    },

    async deletePasskey(
      actor: PersonalSession,
      passkeyId: string,
      currentPassword: string | undefined,
    ) {
      const { userId } = actor;
      const passwordHash = await verifySensitiveCredential(db, actor, currentPassword);

      await db.transaction(async (tx) => {
        await lockReauthenticatedUser(tx, actor, passwordHash);
        const [{ required }, summary] = await Promise.all([
          evaluateMfaPolicy(tx, settings, userId),
          getUserMfaSummary(tx, userId),
        ]);
        const target = summary.passkeys.find((item) => item.id === passkeyId);
        if (!target) throw DomainError.notFound("errors.mfaPasskeyNotFound");

        const remainingPasskeys = summary.passkeys.length - 1;
        if (required && !summary.totpEnabled && remainingPasskeys === 0) {
          throw DomainError.badRequest("errors.mfaPolicyRequiresFactor");
        }

        await tx
          .delete(passkeysTable)
          .where(and(eq(passkeysTable.id, passkeyId), eq(passkeysTable.userId, userId)));
        if (!summary.totpEnabled && remainingPasskeys === 0) {
          await tx.delete(recoveryCodesTable).where(eq(recoveryCodesTable.userId, userId));
        }
      });

      await recordCommittedAuditDiff({ meta: { factor: "webauthn", passkeyId, deleted: true } });
      return { deleted: true as const };
    },

    async regenerateRecoveryCodes(actor: PersonalSession, currentPassword: string | undefined) {
      const { userId } = actor;
      const passwordHash = await verifySensitiveCredential(db, actor, currentPassword);

      const recoveryCodes = await db.transaction(async (tx) => {
        await lockReauthenticatedUser(tx, actor, passwordHash);
        const summary = await getUserMfaSummary(tx, userId);
        if (!summary.enrolled) throw DomainError.badRequest("errors.mfaNotEnrolled");
        return insertRecoveryCodes(tx, userId);
      });

      await recordCommittedAuditDiff({ meta: { regeneratedCount: recoveryCodes.length } });
      return { recoveryCodes };
    },
  };
}
