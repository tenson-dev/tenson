import { z } from "@hono/zod-openapi";
import { MFA_POLICY_VALUES } from "@workspace/shared/settings";

export const MFA_METHODS = ["totp", "webauthn", "recovery_code"] as const;
export type MfaMethod = (typeof MFA_METHODS)[number];

export const mfaMethodSchema = z.enum(MFA_METHODS).openapi("MfaMethod");

export const mfaPasskeyItemSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    deviceType: z.enum(["singleDevice", "multiDevice"]),
    backedUp: z.boolean(),
    transports: z.array(z.string()).nullable(),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime().nullable(),
  })
  .openapi("MfaPasskeyItem");

export const mfaStatusResponseSchema = z
  .object({
    policy: z.enum(MFA_POLICY_VALUES),
    mfaRequired: z.boolean(),
    mfaEnabled: z.boolean(),
    totp: z.object({
      enabled: z.boolean(),
      verifiedAt: z.iso.datetime().nullable(),
    }),
    passkeys: z.array(mfaPasskeyItemSchema),
    recoveryCodesRemaining: z.number().int().nonnegative(),
  })
  .openapi("MfaStatusResponse");

export const totpSetupResponseSchema = z
  .object({
    secret: z.string(),
    otpauthUri: z.string(),
    issuer: z.string(),
    accountName: z.string(),
  })
  .openapi("TotpSetupResponse");

export const totpVerifyBodySchema = z
  .strictObject({
    code: z.string().trim().min(6).max(16),
  })
  .openapi("TotpVerifyRequest");

export const totpVerifyResponseSchema = z
  .object({
    enabled: z.literal(true),
    recoveryCodes: z.array(z.string()).nullable(),
  })
  .openapi("TotpVerifyResponse");

export const mfaCurrentPasswordBodySchema = z
  .strictObject({
    currentPassword: z.string().min(1).max(256).optional(),
  })
  .openapi("MfaCurrentPasswordRequest");

export const passkeyRegistrationOptionsResponseSchema = z
  .object({
    challengeId: z.string(),
    options: z.record(z.string(), z.unknown()),
  })
  .openapi("PasskeyRegistrationOptionsResponse");

export const passkeyRegistrationVerifyBodySchema = z
  .strictObject({
    challengeId: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(80),
    response: z.record(z.string(), z.unknown()),
  })
  .openapi("PasskeyRegistrationVerifyRequest");

export const passkeyRegistrationVerifyResponseSchema = z
  .object({
    passkey: mfaPasskeyItemSchema,
    recoveryCodes: z.array(z.string()).nullable(),
  })
  .openapi("PasskeyRegistrationVerifyResponse");

export const passkeyRenameBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
  })
  .openapi("PasskeyRenameRequest");

export const recoveryCodesResponseSchema = z
  .object({
    recoveryCodes: z.array(z.string()),
  })
  .openapi("MfaRecoveryCodesResponse");

export const mfaLoginChallengeResponseSchema = z
  .object({
    methods: z.array(mfaMethodSchema).min(1),
    expiresAt: z.iso.datetime(),
  })
  .openapi("MfaLoginChallengeResponse");

export const mfaLoginVerifyBodySchema = z
  .discriminatedUnion("method", [
    z.strictObject({
      method: z.literal("totp"),
      code: z.string().trim().min(6).max(16),
    }),
    z.strictObject({
      method: z.literal("recovery_code"),
      code: z.string().trim().min(4).max(32),
    }),
    z.strictObject({
      method: z.literal("webauthn"),
      response: z.record(z.string(), z.unknown()),
    }),
  ])
  .openapi("MfaLoginVerifyRequest");
