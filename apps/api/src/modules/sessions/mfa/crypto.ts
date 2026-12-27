import { randomBytes } from "node:crypto";

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  SimpleWebAuthnError,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import {
  decryptField,
  encryptField,
  type FieldCryptoKeyRing,
  isCurrentFieldCiphertext,
} from "@tenson/db";
import { Secret, TOTP } from "otpauth";

import { logger } from "../../../lib/infra/observability";
import { hashToken } from "../store";

const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1;
const TOTP_ISSUER = "Tenson";
const RECOVERY_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RECOVERY_CODE_COUNT = 10;

function totpCryptoContext(userId: string) {
  return {
    table: "sys_mfa_totp",
    column: "secret_encrypted",
    recordId: userId,
  } as const;
}

export function generateTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

export function encryptTotpSecret(
  secret: string,
  userId: string,
  keyRing: FieldCryptoKeyRing,
): string {
  return encryptField(secret, keyRing, totpCryptoContext(userId));
}

export function decryptTotpSecret(
  encrypted: string,
  userId: string,
  keyRing: FieldCryptoKeyRing,
): string {
  return decryptField(encrypted, keyRing, totpCryptoContext(userId));
}

export function refreshTotpSecret(
  encrypted: string,
  userId: string,
  keyRing: FieldCryptoKeyRing,
): string {
  const plaintext = decryptTotpSecret(encrypted, userId, keyRing);
  return isCurrentFieldCiphertext(encrypted, keyRing)
    ? encrypted
    : encryptTotpSecret(plaintext, userId, keyRing);
}

export function buildTotpUri(secret: string, accountName: string, issuer = TOTP_ISSUER): string {
  return new TOTP({
    issuer,
    label: accountName,
    algorithm: "SHA1",
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: Secret.fromBase32(secret),
  }).toString();
}

export function verifyTotpCode(
  secret: string,
  code: string,
  nowMs = Date.now(),
): { valid: true; counter: number } | { valid: false } {
  const normalized = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return { valid: false };

  const totp = new TOTP({
    algorithm: "SHA1",
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: Secret.fromBase32(secret),
  });
  const delta = totp.validate({ token: normalized, window: TOTP_WINDOW, timestamp: nowMs });
  if (delta === null) return { valid: false };
  return { valid: true, counter: Math.floor(nowMs / (TOTP_PERIOD_SECONDS * 1000)) + delta };
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    const bytes = randomBytes(8);
    let raw = "";
    for (const byte of bytes) {
      raw += RECOVERY_CODE_ALPHABET[byte % RECOVERY_CODE_ALPHABET.length];
    }
    codes.add(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return [...codes];
}

export function normalizeRecoveryCode(code: string): string {
  return code.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

export function hashRecoveryCode(authSecret: string, userId: string, rawCode: string): string {
  return hashToken(authSecret, "mfa-recovery", `${userId}:${normalizeRecoveryCode(rawCode)}`);
}

export interface WebAuthnRpConfig {
  rpID: string;
  rpName: string;
  expectedOrigin: string[];
}

export function resolveWebAuthnRp(
  appUrl: string,
  trustedOrigins: readonly string[] = [],
  rpName = TOTP_ISSUER,
): WebAuthnRpConfig {
  const appOrigin = new URL(appUrl);
  const origins = new Set<string>([appOrigin.origin]);
  for (const origin of trustedOrigins) {
    const parsed = URL.parse(origin);
    if (parsed) origins.add(parsed.origin);
  }
  return {
    rpID: appOrigin.hostname,
    rpName,
    expectedOrigin: [...origins],
  };
}

export interface StoredPasskey {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[] | null;
}

function toTransports(transports: string[] | null): AuthenticatorTransport[] | undefined {
  return transports && transports.length > 0 ? (transports as AuthenticatorTransport[]) : undefined;
}

export function createPasskeyRegistrationOptions(
  rp: WebAuthnRpConfig,
  user: { id: string; username: string; name: string },
  existing: readonly StoredPasskey[],
) {
  return generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userID: new TextEncoder().encode(user.id),
    userName: user.username,
    userDisplayName: user.name,
    attestationType: "none",
    excludeCredentials: existing.map((cred) => ({
      id: cred.credentialId,
      transports: toTransports(cred.transports),
    })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "preferred",
    },
  });
}

// Verifier errors can include credential data and the expected challenge.
function verificationFailure(operation: "registration" | "authentication", error: unknown) {
  if (!(error instanceof SimpleWebAuthnError)) {
    logger.warn(
      { scope: "mfa:webauthn", operation },
      "WebAuthn verifier threw an unexpected error",
    );
  }
  return null;
}

export async function verifyPasskeyRegistration(
  rp: WebAuthnRpConfig,
  expectedChallenge: string,
  response: RegistrationResponseJSON,
) {
  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge,
    expectedOrigin: rp.expectedOrigin,
    expectedRPID: rp.rpID,
    requireUserVerification: false,
  }).catch((error: unknown) => verificationFailure("registration", error));
  if (!result?.verified || !result.registrationInfo) return null;
  const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
  return {
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString("base64url"),
    counter: credential.counter,
    transports: credential.transports ?? null,
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
  };
}

export function createPasskeyAuthenticationOptions(
  rp: WebAuthnRpConfig,
  credentials: readonly StoredPasskey[],
) {
  return generateAuthenticationOptions({
    rpID: rp.rpID,
    allowCredentials: credentials.map((cred) => ({
      id: cred.credentialId,
      transports: toTransports(cred.transports),
    })),
    userVerification: "preferred",
  });
}

export async function verifyPasskeyAuthentication(
  rp: WebAuthnRpConfig,
  expectedChallenge: string,
  credential: StoredPasskey,
  response: AuthenticationResponseJSON,
) {
  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: rp.expectedOrigin,
    expectedRPID: rp.rpID,
    credential: {
      id: credential.credentialId,
      publicKey: new Uint8Array(Buffer.from(credential.publicKey, "base64url")),
      counter: credential.counter,
      transports: toTransports(credential.transports),
    },
    requireUserVerification: false,
  }).catch((error: unknown) => verificationFailure("authentication", error));
  if (!result?.verified) return null;
  const { newCounter, credentialDeviceType, credentialBackedUp } = result.authenticationInfo;
  // WebAuthn Level 2 §7.2: if the authenticator uses a non-zero counter, reject non-increasing values.
  if ((credential.counter > 0 || newCounter > 0) && newCounter <= credential.counter) {
    return null;
  }
  return {
    newCounter,
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
  };
}
