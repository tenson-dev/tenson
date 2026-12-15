import { randomUUID } from "node:crypto";

import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { ERROR_CODES, SESSION_REVOKE_REASONS } from "@workspace/shared";
import { and, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { recordCommittedAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import type { SettingsReader } from "../settings/reader";
import { LoginLockedError } from "./authentication";
import type { LoginLockout } from "./login-lockout";
import {
  buildTotpUri,
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  resolveWebAuthnRp,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
  verifyTotpCode,
} from "./mfa-crypto";
import { evaluateMfaPolicy, getUserMfaSummary } from "./mfa-policy";
import type { mfaLoginVerifyBodySchema } from "./mfa-schema";
import {
  type PersonalSession,
  requireRecentSso,
  verifySensitiveCredential,
} from "./reauthentication";
import {
  cookieMaxAge,
  type createMfaChallengeCookie,
  type createSessionCookie,
  deleteSessions,
  generateToken,
  hashToken,
  insertSession,
  MFA_CHALLENGE_TTL_MS,
  type RevocableSession,
  sessionsRelatedTo,
  sessionUser,
} from "./store";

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

export function createMfaService(options: {
  db: Database;
  authSecret: string;
  appUrl: string;
  trustedOrigins?: readonly string[];
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  settings: SettingsReader;
  loginLockout: LoginLockout;
  sessionCookie: ReturnType<typeof createSessionCookie>;
  mfaCookie: ReturnType<typeof createMfaChallengeCookie>;
  publishMfaReset: (sessions: readonly RevocableSession[]) => Promise<void>;
}) {
  const {
    db,
    authSecret,
    appUrl,
    trustedOrigins,
    fieldCryptoKeyRing,
    settings,
    loginLockout,
    sessionCookie,
    mfaCookie,
    publishMfaReset,
  } = options;
  const rp = resolveWebAuthnRp(appUrl, trustedOrigins);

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

  async function deleteAllMfaRows(tx: DatabaseTransaction, userIds: readonly string[]) {
    if (userIds.length === 0) return;
    const ids = [...userIds];
    await Promise.all([
      tx.delete(totpTable).where(inArray(totpTable.userId, ids)),
      tx.delete(passkeysTable).where(inArray(passkeysTable.userId, ids)),
      tx.delete(recoveryCodesTable).where(inArray(recoveryCodesTable.userId, ids)),
      tx.delete(challengesTable).where(inArray(challengesTable.userId, ids)),
    ]);
  }

  async function loadActiveLoginChallenge(headers: Headers) {
    const rawToken = mfaCookie.read(headers);
    if (!rawToken)
      throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaChallengeInvalid");

    const tokenHash = hashToken(authSecret, "mfa-challenge", rawToken);
    const [row] = await db
      .select({
        challenge: {
          id: challengesTable.id,
          userId: challengesTable.userId,
          webauthnChallenge: challengesTable.webauthnChallenge,
          expiresAt: challengesTable.expiresAt,
        },
        user: {
          ...sessionUser,
          banned: users.banned,
          deletedAt: users.deletedAt,
        },
      })
      .from(challengesTable)
      .innerJoin(users, eq(users.id, challengesTable.userId))
      .where(
        and(
          eq(challengesTable.tokenHash, tokenHash),
          eq(challengesTable.purpose, "login"),
          gt(challengesTable.expiresAt, sql`clock_timestamp()`),
        ),
      );

    if (!row || row.user.banned || row.user.deletedAt !== null) {
      throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaChallengeInvalid");
    }

    const [{ policy }, summary] = await Promise.all([
      evaluateMfaPolicy(db, settings, row.user.id),
      getUserMfaSummary(db, row.user.id),
    ]);
    if (policy === "off" || !summary.enrolled) {
      throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaChallengeInvalid");
    }

    return { challenge: row.challenge, user: row.user, summary };
  }

  async function recordMfaLoginFailure(
    user: { id: string; username: string },
    attempt: { ip: string | null; userAgent: string | null },
    failReason: string,
  ) {
    await db.insert(schema.sysLoginLogs).values({
      username: user.username,
      userId: user.id,
      ip: attempt.ip,
      userAgent: attempt.userAgent,
      status: "failure",
      failReason,
    });
  }

  return {
    deleteMfaDataForUsers: deleteAllMfaRows,

    async issueLoginChallenge(
      tx: DatabaseTransaction,
      input: { userId: string; ipAddress: string | null; userAgent: string | null },
    ) {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + MFA_CHALLENGE_TTL_MS);
      const rawToken = generateToken();
      await tx.insert(challengesTable).values({
        id: randomUUID(),
        userId: input.userId,
        purpose: "login",
        tokenHash: hashToken(authSecret, "mfa-challenge", rawToken),
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        expiresAt,
      });
      return {
        expiresAt,
        setCookie: mfaCookie.set(rawToken, cookieMaxAge(expiresAt)),
      };
    },

    async clearLoginChallenge(headers: Headers): Promise<string[]> {
      const rawToken = mfaCookie.read(headers);
      if (!rawToken) return [];
      const tokenHash = hashToken(authSecret, "mfa-challenge", rawToken);
      await db
        .delete(challengesTable)
        .where(and(eq(challengesTable.tokenHash, tokenHash), eq(challengesTable.purpose, "login")));
      return [mfaCookie.clear()];
    },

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
      input: { challengeId: string; name: string; response: Record<string, unknown> },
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

      let verified;
      try {
        verified = await verifyPasskeyRegistration(
          rp,
          pending.webauthnChallenge,
          input.response as unknown as RegistrationResponseJSON,
        );
      } catch {
        verified = null;
      }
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

    async getLoginMfaChallenge(headers: Headers) {
      const { challenge, summary } = await loadActiveLoginChallenge(headers);
      return {
        methods: summary.methods,
        expiresAt: challenge.expiresAt.toISOString(),
      };
    },

    async startLoginPasskeyOptions(headers: Headers) {
      const { challenge, user } = await loadActiveLoginChallenge(headers);
      const credentials = await db
        .select({
          credentialId: passkeysTable.credentialId,
          publicKey: passkeysTable.publicKey,
          counter: passkeysTable.counter,
          transports: passkeysTable.transports,
        })
        .from(passkeysTable)
        .where(eq(passkeysTable.userId, user.id));

      if (credentials.length === 0) throw DomainError.badRequest("errors.mfaNotEnrolled");

      const authOptions = await createPasskeyAuthenticationOptions(rp, credentials);
      await db
        .update(challengesTable)
        .set({ webauthnChallenge: authOptions.challenge })
        .where(eq(challengesTable.id, challenge.id));

      return authOptions as unknown as Record<string, unknown>;
    },

    async verifyLoginMfa(
      headers: Headers,
      input: z.output<typeof mfaLoginVerifyBodySchema>,
      attempt: { ip: string | null; userAgent: string | null },
    ) {
      const { challenge, user } = await loadActiveLoginChallenge(headers);

      const lockDelay = await loginLockout.attempt(user.username, "check");
      if (lockDelay > 0) {
        await recordMfaLoginFailure(user, attempt, "LOGIN_LOCKED");
        throw new LoginLockedError(Math.ceil(lockDelay / 1000));
      }

      // Pre-verify cryptographic assertions outside the write transaction.
      let totpMatchedCounter: number | null = null;
      let passkeyVerified: {
        id: string;
        newCounter: number;
        deviceType: "singleDevice" | "multiDevice";
        backedUp: boolean;
      } | null = null;
      let recoveryCodeHash: string | null = null;

      if (input.method === "totp") {
        const [totpRow] = await db
          .select({
            secretEncrypted: totpTable.secretEncrypted,
            lastUsedCounter: totpTable.lastUsedCounter,
          })
          .from(totpTable)
          .where(and(eq(totpTable.userId, user.id), isNotNull(totpTable.verifiedAt)));

        if (!totpRow) {
          await loginLockout.attempt(user.username, "failure");
          await recordMfaLoginFailure(user, attempt, "MFA_INVALID_CODE");
          throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaCodeInvalid");
        }
        const secret = decryptTotpSecret(totpRow.secretEncrypted, user.id, fieldCryptoKeyRing);
        const check = verifyTotpCode(secret, input.code);
        if (
          !check.valid ||
          (totpRow.lastUsedCounter !== null && check.counter <= totpRow.lastUsedCounter)
        ) {
          await loginLockout.attempt(user.username, "failure");
          await recordMfaLoginFailure(user, attempt, "MFA_INVALID_CODE");
          throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaCodeInvalid");
        }
        totpMatchedCounter = check.counter;
      } else if (input.method === "webauthn") {
        const responseId = typeof input.response.id === "string" ? input.response.id : "";
        const [cred] = responseId
          ? await db
              .select({
                id: passkeysTable.id,
                credentialId: passkeysTable.credentialId,
                publicKey: passkeysTable.publicKey,
                counter: passkeysTable.counter,
                transports: passkeysTable.transports,
              })
              .from(passkeysTable)
              .where(
                and(eq(passkeysTable.userId, user.id), eq(passkeysTable.credentialId, responseId)),
              )
          : [];

        let verified = null;
        if (cred && challenge.webauthnChallenge) {
          try {
            verified = await verifyPasskeyAuthentication(
              rp,
              challenge.webauthnChallenge,
              cred,
              input.response as unknown as AuthenticationResponseJSON,
            );
          } catch {
            verified = null;
          }
        }
        if (!cred || !verified) {
          await loginLockout.attempt(user.username, "failure");
          await recordMfaLoginFailure(user, attempt, "MFA_INVALID_PASSKEY");
          throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaPasskeyInvalid");
        }
        passkeyVerified = { id: cred.id, ...verified };
      } else {
        recoveryCodeHash = hashRecoveryCode(authSecret, user.id, input.code);
      }

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select({
            user: sessionUser,
            banned: users.banned,
            deletedAt: users.deletedAt,
          })
          .from(users)
          .where(eq(users.id, user.id))
          .for("update");
        if (!locked || locked.banned || locked.deletedAt !== null) {
          return { error: "challenge" as const };
        }

        let matchedRecoveryCodeId: number | null = null;
        if (input.method === "totp" && totpMatchedCounter !== null) {
          const [currentTotp] = await tx
            .select({ lastUsedCounter: totpTable.lastUsedCounter })
            .from(totpTable)
            .where(and(eq(totpTable.userId, user.id), isNotNull(totpTable.verifiedAt)))
            .for("update");
          if (
            !currentTotp ||
            (currentTotp.lastUsedCounter !== null &&
              totpMatchedCounter <= currentTotp.lastUsedCounter)
          ) {
            return { error: "totp" as const };
          }
        } else if (input.method === "webauthn" && passkeyVerified) {
          const [currentCred] = await tx
            .select({ counter: passkeysTable.counter })
            .from(passkeysTable)
            .where(and(eq(passkeysTable.id, passkeyVerified.id), eq(passkeysTable.userId, user.id)))
            .for("update");
          if (
            !currentCred ||
            ((currentCred.counter > 0 || passkeyVerified.newCounter > 0) &&
              passkeyVerified.newCounter <= currentCred.counter)
          ) {
            return { error: "webauthn" as const };
          }
        } else if (input.method === "recovery_code" && recoveryCodeHash) {
          const [unusedCode] = await tx
            .select({ id: recoveryCodesTable.id })
            .from(recoveryCodesTable)
            .where(
              and(
                eq(recoveryCodesTable.userId, user.id),
                eq(recoveryCodesTable.codeHash, recoveryCodeHash),
                isNull(recoveryCodesTable.usedAt),
              ),
            )
            .for("update");
          if (!unusedCode) return { error: "recovery_code" as const };
          matchedRecoveryCodeId = unusedCode.id;
        }

        const [activeChallenge] = await tx
          .select({ id: challengesTable.id })
          .from(challengesTable)
          .where(
            and(
              eq(challengesTable.id, challenge.id),
              eq(challengesTable.purpose, "login"),
              gt(challengesTable.expiresAt, sql`clock_timestamp()`),
            ),
          )
          .for("update");
        if (!activeChallenge) return { error: "challenge" as const };

        const delay = await loginLockout.attempt(user.username, "success");
        if (delay > 0) return { lockedSeconds: Math.ceil(delay / 1000) };

        const now = new Date();
        if (input.method === "totp" && totpMatchedCounter !== null) {
          await tx
            .update(totpTable)
            .set({ lastUsedCounter: totpMatchedCounter, updatedAt: now })
            .where(eq(totpTable.userId, user.id));
        } else if (input.method === "webauthn" && passkeyVerified) {
          await tx
            .update(passkeysTable)
            .set({
              counter: passkeyVerified.newCounter,
              deviceType: passkeyVerified.deviceType,
              backedUp: passkeyVerified.backedUp,
              lastUsedAt: now,
              updatedAt: now,
            })
            .where(eq(passkeysTable.id, passkeyVerified.id));
        } else if (matchedRecoveryCodeId !== null) {
          await tx
            .update(recoveryCodesTable)
            .set({ usedAt: now })
            .where(eq(recoveryCodesTable.id, matchedRecoveryCodeId));
        }

        await tx.delete(challengesTable).where(eq(challengesTable.id, activeChallenge.id));

        const issued = await insertSession(tx, authSecret, {
          userId: locked.user.id,
          ipAddress: attempt.ip,
          userAgent: attempt.userAgent,
        });
        await tx.insert(schema.sysLoginLogs).values({
          username: locked.user.username,
          userId: locked.user.id,
          ip: attempt.ip,
          userAgent: attempt.userAgent,
          status: "success",
        });
        return { user: locked.user, issued };
      });

      if ("lockedSeconds" in result && result.lockedSeconds !== undefined) {
        await recordMfaLoginFailure(user, attempt, "LOGIN_LOCKED");
        throw new LoginLockedError(result.lockedSeconds);
      }
      if ("error" in result) {
        if (result.error === "recovery_code") {
          await loginLockout.attempt(user.username, "failure");
          await recordMfaLoginFailure(user, attempt, "MFA_INVALID_RECOVERY_CODE");
          throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaRecoveryCodeInvalid");
        }
        if (result.error === "totp") {
          await loginLockout.attempt(user.username, "failure");
          await recordMfaLoginFailure(user, attempt, "MFA_INVALID_CODE");
          throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaCodeInvalid");
        }
        if (result.error === "webauthn") {
          await loginLockout.attempt(user.username, "failure");
          await recordMfaLoginFailure(user, attempt, "MFA_INVALID_PASSKEY");
          throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaPasskeyInvalid");
        }
        throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaChallengeInvalid");
      }

      return {
        user: result.user,
        setCookies: [
          sessionCookie.set(result.issued.token, cookieMaxAge(result.issued.expiresAt)),
          mfaCookie.clear(),
        ],
      };
    },

    async resetUserMfa(
      userId: string,
      authorize: (tx: DatabaseTransaction) => Promise<{ id: string; username: string }>,
    ) {
      const { target, revoked } = await db.transaction(async (tx) => {
        const target = await authorize(tx);
        await deleteAllMfaRows(tx, [target.id]);
        const revoked = await deleteSessions(tx, sessionsRelatedTo(target.id));
        return { target, revoked };
      });
      await recordCommittedAuditDiff({
        before: target,
        after: { ...target, mfaReset: true },
      });
      await publishMfaReset(revoked);
    },
  };
}

export { SESSION_REVOKE_REASONS };
