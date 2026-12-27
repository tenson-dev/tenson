import { randomUUID } from "node:crypto";

import { schema } from "@tenson/db";
import { ERROR_CODES } from "@tenson/shared";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../../lib/errors";
import type { DatabaseTransaction } from "../../authz/service";
import { LoginLockedError } from "../authentication";
import {
  cookieMaxAge,
  generateToken,
  hashToken,
  insertSession,
  MFA_CHALLENGE_TTL_MS,
  sessionUser,
} from "../store";
import {
  createPasskeyAuthenticationOptions,
  decryptTotpSecret,
  hashRecoveryCode,
  verifyPasskeyAuthentication,
  verifyTotpCode,
  type WebAuthnRpConfig,
} from "./crypto";
import type { MfaServiceOptions } from "./options";
import { evaluateMfaPolicy, getUserMfaSummary } from "./policy";
import type { mfaLoginVerifyBodySchema } from "./schema";
import { authenticationResponseSchema } from "./webauthn";

const users = schema.sysUsers;
const totpTable = schema.sysMfaTotp;
const passkeysTable = schema.sysMfaWebauthnCredentials;
const recoveryCodesTable = schema.sysMfaRecoveryCodes;
const challengesTable = schema.sysMfaChallenges;

type LoginInput = z.output<typeof mfaLoginVerifyBodySchema>;
type LoginAttempt = { ip: string | null; userAgent: string | null };

export function createLoginMfa(
  {
    db,
    authSecret,
    fieldCryptoKeyRing,
    settings,
    loginLockout,
    sessionCookie,
    mfaCookie,
  }: Omit<MfaServiceOptions, "appUrl" | "trustedOrigins" | "publishMfaReset">,
  rp: WebAuthnRpConfig,
) {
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
    attempt: LoginAttempt,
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

  type ActiveChallenge = Awaited<ReturnType<typeof loadActiveLoginChallenge>>;

  // Verify outside the write transaction. Counters and single-use codes are checked again under lock.
  async function verifyFactor(
    { user, challenge }: ActiveChallenge,
    input: LoginInput,
    attempt: LoginAttempt,
  ) {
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
      return { method: input.method, counter: check.counter };
    } else if (input.method === "webauthn") {
      const response = authenticationResponseSchema.safeParse(input.response);
      const [cred] = response.success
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
              and(
                eq(passkeysTable.userId, user.id),
                eq(passkeysTable.credentialId, response.data.id),
              ),
            )
        : [];

      const verified =
        response.success && cred && challenge.webauthnChallenge
          ? await verifyPasskeyAuthentication(rp, challenge.webauthnChallenge, cred, response.data)
          : null;
      if (!cred || !verified) {
        await loginLockout.attempt(user.username, "failure");
        await recordMfaLoginFailure(user, attempt, "MFA_INVALID_PASSKEY");
        throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.mfaPasskeyInvalid");
      }
      return { method: input.method, id: cred.id, ...verified };
    }
    return { method: input.method, codeHash: hashRecoveryCode(authSecret, user.id, input.code) };
  }

  async function commitLogin(
    { user, challenge }: ActiveChallenge,
    factor: Awaited<ReturnType<typeof verifyFactor>>,
    attempt: LoginAttempt,
  ) {
    return db.transaction(async (tx) => {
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
      if (factor.method === "totp") {
        const [currentTotp] = await tx
          .select({ lastUsedCounter: totpTable.lastUsedCounter })
          .from(totpTable)
          .where(and(eq(totpTable.userId, user.id), isNotNull(totpTable.verifiedAt)))
          .for("update");
        if (
          !currentTotp ||
          (currentTotp.lastUsedCounter !== null && factor.counter <= currentTotp.lastUsedCounter)
        ) {
          return { error: "totp" as const };
        }
      } else if (factor.method === "webauthn") {
        const [currentCred] = await tx
          .select({ counter: passkeysTable.counter })
          .from(passkeysTable)
          .where(and(eq(passkeysTable.id, factor.id), eq(passkeysTable.userId, user.id)))
          .for("update");
        if (
          !currentCred ||
          ((currentCred.counter > 0 || factor.newCounter > 0) &&
            factor.newCounter <= currentCred.counter)
        ) {
          return { error: "webauthn" as const };
        }
      } else if (factor.method === "recovery_code") {
        const [unusedCode] = await tx
          .select({ id: recoveryCodesTable.id })
          .from(recoveryCodesTable)
          .where(
            and(
              eq(recoveryCodesTable.userId, user.id),
              eq(recoveryCodesTable.codeHash, factor.codeHash),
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
      if (factor.method === "totp") {
        await tx
          .update(totpTable)
          .set({ lastUsedCounter: factor.counter, updatedAt: now })
          .where(eq(totpTable.userId, user.id));
      } else if (factor.method === "webauthn") {
        await tx
          .update(passkeysTable)
          .set({
            counter: factor.newCounter,
            deviceType: factor.deviceType,
            backedUp: factor.backedUp,
            lastUsedAt: now,
            updatedAt: now,
          })
          .where(eq(passkeysTable.id, factor.id));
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
  }

  return {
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

    async verifyLoginMfa(headers: Headers, input: LoginInput, attempt: LoginAttempt) {
      const active = await loadActiveLoginChallenge(headers);
      const { user } = active;

      const lockDelay = await loginLockout.attempt(user.username, "check");
      if (lockDelay > 0) {
        await recordMfaLoginFailure(user, attempt, "LOGIN_LOCKED");
        throw new LoginLockedError(Math.ceil(lockDelay / 1000));
      }

      const factor = await verifyFactor(active, input, attempt);
      const result = await commitLogin(active, factor, attempt);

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
  };
}
