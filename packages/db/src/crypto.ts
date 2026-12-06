import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

const AES_GCM_ALGORITHM = "aes-256-gcm";
const AES_GCM_IV_BYTES = 12;
const AES_GCM_AUTH_TAG_BYTES = 16;
const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const KEY_VERSION_PATTERN = /^v[1-9]\d*$/;
const BLIND_INDEX_HKDF_SALT = Buffer.from("tanstack-admin:blind-index:salt:v1", "utf8");
const BLIND_INDEX_HKDF_INFO = Buffer.from("tanstack-admin:blind-index:hmac-sha256:v1", "utf8");

export class FieldCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FieldCryptoError";
  }
}

export interface FieldCryptoKeyRing {
  readonly currentVersion: string;
  readonly keys: Readonly<Record<string, Buffer>>;
  readonly blindIndexKey: Buffer;
}

export interface CreateFieldCryptoKeyRingOptions {
  /** Active 64-char hex (256-bit) AES-256-GCM encryption key. */
  primaryKeyHex: string;
  /** Version label prefix for newly encrypted payloads, e.g. `"v1"`. */
  primaryVersion?: string;
  /** Read-only legacy key map `{ v1: "<64-hex>" }` for zero-downtime key rotation. */
  legacyKeys?: Record<string, string>;
  /** Optional dedicated 64-char hex HMAC-SHA256 blind-index key; derived via HKDF when omitted. */
  blindIndexKeyHex?: string;
}

function parseHexKey(hex: string, label: string): Buffer {
  const trimmed = hex.trim();
  if (!HEX_KEY_PATTERN.test(trimmed)) {
    throw new FieldCryptoError(`${label} must be a 64-character hexadecimal string`);
  }
  return Buffer.from(trimmed, "hex");
}

function assertValidVersion(version: string): string {
  const trimmed = version.trim();
  if (!KEY_VERSION_PATTERN.test(trimmed)) {
    throw new FieldCryptoError('Invalid encryption key version (expected format "v<N>", e.g. v1)');
  }
  return trimmed;
}

/**
 * Parses comma-separated legacy key definitions `"v1:<64-hex>,v2:<64-hex>"` into a validated map.
 * Never echoes raw entry values in error messages to avoid leaking key material into logs.
 */
export function parseLegacyEncryptionKeys(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim().length === 0) {
    return {};
  }

  const parsed: Record<string, string> = {};
  let entryIndex = 0;
  for (const segment of raw.split(",")) {
    entryIndex += 1;
    const entry = segment.trim();
    if (!entry) continue;
    const colonIndex = entry.indexOf(":");
    if (colonIndex <= 0) {
      throw new FieldCryptoError(
        `Invalid legacy encryption key entry #${entryIndex} (expected "v<N>:<64-hex>")`,
      );
    }
    const version = assertValidVersion(entry.slice(0, colonIndex));
    const keyHex = entry.slice(colonIndex + 1).trim();
    parseHexKey(keyHex, `Legacy key ${version}`);
    if (version in parsed) {
      throw new FieldCryptoError(`Duplicate legacy encryption key version "${version}"`);
    }
    parsed[version] = keyHex;
  }

  return parsed;
}

/**
 * Builds an immutable multi-version AES-256-GCM + HMAC-SHA256 key ring supporting zero-downtime
 * key rotation.
 */
export function createFieldCryptoKeyRing(
  options: CreateFieldCryptoKeyRingOptions,
): FieldCryptoKeyRing {
  const currentVersion = assertValidVersion(options.primaryVersion ?? "v1");
  const primaryKey = parseHexKey(options.primaryKeyHex, "Primary field encryption key");

  const keys: Record<string, Buffer> = {};
  if (options.legacyKeys) {
    for (const [rawVersion, keyHex] of Object.entries(options.legacyKeys)) {
      const version = assertValidVersion(rawVersion);
      if (version === currentVersion) {
        throw new FieldCryptoError(
          `Legacy field encryption key version "${version}" collides with primary version`,
        );
      }
      keys[version] = parseHexKey(keyHex, `Legacy field encryption key (${version})`);
    }
  }
  keys[currentVersion] = primaryKey;

  const blindIndexKey =
    options.blindIndexKeyHex && options.blindIndexKeyHex.trim().length > 0
      ? parseHexKey(options.blindIndexKeyHex, "Blind index key")
      : Buffer.from(
          hkdfSync("sha256", primaryKey, BLIND_INDEX_HKDF_SALT, BLIND_INDEX_HKDF_INFO, 32),
        );

  return {
    currentVersion,
    keys,
    blindIndexKey,
  };
}

/**
 * Encrypts a UTF-8 plaintext value with AES-256-GCM using a fresh 96-bit random IV and binds
 * the key version label as AAD. Output format: `v{N}:<iv>:<authTag>:<ciphertext>` (base64url).
 */
export function encryptField(plaintext: string, keyRing: FieldCryptoKeyRing): string {
  const key = keyRing.keys[keyRing.currentVersion];
  if (!key) {
    throw new FieldCryptoError(`Active key version "${keyRing.currentVersion}" missing from ring`);
  }

  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv(AES_GCM_ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(keyRing.currentVersion, "utf8"));

  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    keyRing.currentVersion,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

/**
 * Decrypts a versioned AES-256-GCM field payload using the matching version key in `keyRing`.
 * Throws `FieldCryptoError` on unknown key version, malformed framing, or tampered IV/tag/ciphertext.
 */
export function decryptField(payload: string, keyRing: FieldCryptoKeyRing): string {
  const parts = payload.split(":");
  if (parts.length !== 4) {
    throw new FieldCryptoError("Malformed encrypted field payload");
  }

  const [version, ivEncoded, authTagEncoded, ciphertextEncoded] = parts as [
    string,
    string,
    string,
    string,
  ];
  if (!KEY_VERSION_PATTERN.test(version)) {
    throw new FieldCryptoError(`Invalid encrypted field key version "${version}"`);
  }

  const key = keyRing.keys[version];
  if (!key) {
    throw new FieldCryptoError(`Unknown encrypted field key version "${version}"`);
  }

  const iv = Buffer.from(ivEncoded, "base64url");
  const authTag = Buffer.from(authTagEncoded, "base64url");
  const ciphertext = Buffer.from(ciphertextEncoded, "base64url");

  if (iv.length !== AES_GCM_IV_BYTES || authTag.length !== AES_GCM_AUTH_TAG_BYTES) {
    throw new FieldCryptoError("Invalid encrypted field IV or authentication tag length");
  }

  try {
    const decipher = createDecipheriv(AES_GCM_ALGORITHM, key, iv);
    decipher.setAAD(Buffer.from(version, "utf8"));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    throw new FieldCryptoError("Failed to authenticate or decrypt encrypted field");
  }
}

/**
 * Computes a deterministic, domain-separated HMAC-SHA256 blind index for exact equality lookups
 * on encrypted columns without exposing plaintext.
 */
export function computeBlindIndex(
  value: string,
  keyRing: FieldCryptoKeyRing,
  scope = "default",
): string {
  return createHmac("sha256", keyRing.blindIndexKey)
    .update(`${scope}:${value.trim().toLowerCase()}`)
    .digest("hex");
}
