import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createSecretKey,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";

const AES_GCM_ALGORITHM = "aes-256-gcm";
const AES_GCM_IV_BYTES = 12;
const AES_GCM_AUTH_TAG_BYTES = 16;
const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const KEY_VERSION_PATTERN = /^v[1-9]\d*$/;
const CONTEXT_FORMAT = "aad1";
// 这两个标识决定派生密钥。更改它们会使已存储的盲索引与新查询不匹配。
const BLIND_INDEX_HKDF_SALT = Buffer.from("tenson:blind-index:salt:v1", "utf8");
const BLIND_INDEX_HKDF_INFO = Buffer.from("tenson:blind-index:hmac-sha256:v1", "utf8");
export const DEFAULT_BLIND_INDEX_BITS = 16;
export const MIN_BLIND_INDEX_BITS = 8;
export const MAX_BLIND_INDEX_BITS = 64;

export class FieldCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FieldCryptoError";
  }
}

export interface FieldCryptoKeyRing {
  readonly currentVersion: string;
  readonly keys: Readonly<Record<string, KeyObject>>;
  readonly blindIndexes: readonly [BlindIndexKey, ...BlindIndexKey[]];
  readonly allowLegacyFormats: boolean;
}

interface BlindIndexKey {
  readonly version: string;
  readonly bits: number;
  readonly key: KeyObject;
}

export interface FieldEncryptionContext {
  readonly table: string;
  readonly column: string;
  readonly recordId: string;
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
  blindIndexVersion?: string;
  blindIndexBits?: number;
  /** Readable on both sides of a rolling key promotion. Only the active key writes indexes. */
  secondaryBlindIndex?: { version: string; bits: number; keyHex: string };
  allowLegacyFormats?: boolean;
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
    throw new FieldCryptoError('Invalid key version (expected format "v<N>", e.g. v1)');
  }
  return trimmed;
}

function createBlindIndexKey(version: string, bits: number, bytes: Buffer): BlindIndexKey {
  if (!Number.isInteger(bits) || bits < MIN_BLIND_INDEX_BITS || bits > MAX_BLIND_INDEX_BITS) {
    throw new FieldCryptoError(
      `Blind index width must be an integer from ${MIN_BLIND_INDEX_BITS} to ${MAX_BLIND_INDEX_BITS}`,
    );
  }
  return Object.freeze({ version: assertValidVersion(version), bits, key: secretKey(bytes) });
}

function secretKey(bytes: Buffer) {
  // KeyObject does not expose a mutable view of the key bytes, including through export().
  return Object.freeze(createSecretKey(bytes));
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
    if (Object.hasOwn(parsed, version)) {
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

  const keys: Record<string, KeyObject> = {};
  if (options.legacyKeys) {
    for (const [rawVersion, keyHex] of Object.entries(options.legacyKeys)) {
      const version = assertValidVersion(rawVersion);
      if (version === currentVersion || Object.hasOwn(keys, version)) {
        throw new FieldCryptoError(`Duplicate field encryption key version "${version}"`);
      }
      keys[version] = secretKey(parseHexKey(keyHex, `Legacy field encryption key (${version})`));
    }
  }
  keys[currentVersion] = secretKey(primaryKey);

  const blindIndexKey =
    options.blindIndexKeyHex && options.blindIndexKeyHex.trim().length > 0
      ? parseHexKey(options.blindIndexKeyHex, "Blind index key")
      : Buffer.from(
          hkdfSync("sha256", primaryKey, BLIND_INDEX_HKDF_SALT, BLIND_INDEX_HKDF_INFO, 32),
        );

  const primaryIndex = createBlindIndexKey(
    options.blindIndexVersion ?? "v1",
    options.blindIndexBits ?? DEFAULT_BLIND_INDEX_BITS,
    blindIndexKey,
  );
  const blindIndexes: [BlindIndexKey, ...BlindIndexKey[]] = [primaryIndex];
  if (options.secondaryBlindIndex) {
    const { version, bits, keyHex } = options.secondaryBlindIndex;
    const secondary = createBlindIndexKey(
      version,
      bits,
      parseHexKey(keyHex, "Secondary blind index key"),
    );
    if (secondary.version === primaryIndex.version) {
      throw new FieldCryptoError(`Duplicate blind index key version "${secondary.version}"`);
    }
    blindIndexes.push(secondary);
  }

  return Object.freeze({
    currentVersion,
    keys: Object.freeze(keys),
    blindIndexes: Object.freeze(blindIndexes),
    allowLegacyFormats: options.allowLegacyFormats ?? true,
  });
}

function fieldAad(version: string, { table, column, recordId }: FieldEncryptionContext) {
  return Buffer.from(JSON.stringify([CONTEXT_FORMAT, version, table, column, recordId]));
}

/** Output format: `v<N>:aad1:<iv>:<authTag>:<ciphertext>` with base64url binary segments. */
export function encryptField(
  plaintext: string,
  keyRing: FieldCryptoKeyRing,
  context: FieldEncryptionContext,
): string {
  const { currentVersion } = keyRing;
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv(AES_GCM_ALGORITHM, keyRing.keys[currentVersion]!, iv, {
    authTagLength: AES_GCM_AUTH_TAG_BYTES,
  });
  cipher.setAAD(fieldAad(currentVersion, context));

  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    currentVersion,
    CONTEXT_FORMAT,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

/** Call after successful authentication when deciding whether a row needs re-encryption. */
export function isCurrentFieldCiphertext(payload: string, keyRing: FieldCryptoKeyRing) {
  return payload.startsWith(`${keyRing.currentVersion}:${CONTEXT_FORMAT}:`);
}

export function decryptField(
  payload: string,
  keyRing: FieldCryptoKeyRing,
  context: FieldEncryptionContext,
): string {
  const [version = "", ...body] = payload.split(":");
  const contextual = body.length === 4 && body[0] === CONTEXT_FORMAT;
  if (!contextual && !(body.length === 3 && keyRing.allowLegacyFormats)) {
    throw new FieldCryptoError("Malformed encrypted field payload");
  }
  if (!KEY_VERSION_PATTERN.test(version)) {
    throw new FieldCryptoError("Invalid encrypted field key version");
  }

  const key = keyRing.keys[version];
  if (!key) {
    throw new FieldCryptoError("Unknown encrypted field key version");
  }

  const [ivEncoded, authTagEncoded, ciphertextEncoded] = (contextual ? body.slice(1) : body) as [
    string,
    string,
    string,
  ];
  const iv = Buffer.from(ivEncoded, "base64url");
  const authTag = Buffer.from(authTagEncoded, "base64url");
  const ciphertext = Buffer.from(ciphertextEncoded, "base64url");

  if (iv.length !== AES_GCM_IV_BYTES || authTag.length !== AES_GCM_AUTH_TAG_BYTES) {
    throw new FieldCryptoError("Invalid encrypted field IV or authentication tag length");
  }

  try {
    const decipher = createDecipheriv(AES_GCM_ALGORITHM, key, iv, {
      authTagLength: AES_GCM_AUTH_TAG_BYTES,
    });
    // Select the AAD from the framing, never retry with legacy AAD after authentication fails.
    decipher.setAAD(contextual ? fieldAad(version, context) : Buffer.from(version));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    throw new FieldCryptoError("Failed to authenticate or decrypt encrypted field");
  }
}

function versionedBlindIndex(value: string, scope: string, { version, bits, key }: BlindIndexKey) {
  const digest = createHmac("sha256", key)
    .update(JSON.stringify(["blind-index", scope, version, bits, value]))
    .digest();
  const truncated = digest.subarray(0, Math.ceil(bits / 8));
  // Clear unused low bits so non-byte-aligned widths disclose exactly the configured bits.
  const unused = truncated.length * 8 - bits;
  const last = truncated.length - 1;
  truncated[last] = truncated[last]! & (0xff << unused);
  return `${version}:${bits}:${truncated.toString("hex")}`;
}

/** Computes the index written with the active key. A hit must be checked against plaintext. */
export function computeBlindIndex(
  value: string,
  keyRing: FieldCryptoKeyRing,
  scope = "default",
): string {
  return versionedBlindIndex(value.trim().toLowerCase(), scope, keyRing.blindIndexes[0]);
}

export function computeBlindIndexCandidates(
  value: string,
  keyRing: FieldCryptoKeyRing,
  scope: string,
): string[] {
  const normalized = value.trim().toLowerCase();
  return keyRing.blindIndexes.flatMap((index) => {
    const candidate = versionedBlindIndex(normalized, scope, index);
    if (!keyRing.allowLegacyFormats) return [candidate];
    // Pre-versioned indexes stored the entire digest using the configured key at the time.
    const historical = createHmac("sha256", index.key)
      .update(`${scope}:${normalized}`)
      .digest("hex");
    return [candidate, historical];
  });
}
