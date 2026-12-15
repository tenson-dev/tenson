import {
  computeBlindIndex,
  computeBlindIndexCandidates,
  decryptField,
  encryptField,
  FieldCryptoError,
  type FieldCryptoKeyRing,
  type FieldEncryptionContext,
  isCurrentFieldCiphertext,
} from "./crypto";

export class SearchableFieldValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SearchableFieldValidationError";
  }
}

export interface SealedFieldValue {
  readonly encrypted: string | null;
  readonly hash: string | null;
}

export interface CreateEncryptedSearchableFieldOptions {
  keyRing: FieldCryptoKeyRing;
  context: Omit<FieldEncryptionContext, "recordId">;
  /** Domain-separation scope for HMAC-SHA256 blind index, e.g. `"user.phone"`. */
  blindIndexContext: string;
  normalize: (raw: string) => string;
  validate: (normalized: string) => boolean;
  invalidMessage: string;
  createValidationError?: (message: string) => Error;
  mask: (plaintext: string | null) => string | null;
  onDecryptError?: (error: FieldCryptoError, recordId: string) => void;
}

export interface BlindIndexLookup {
  readonly candidates: readonly string[];
  matches: (recordId: string, ciphertext: string | null) => boolean;
}

export interface EncryptedSearchableField {
  /**
   * Normalizes, validates, encrypts, and blind-indexes a PII value into an atomic `{ encrypted, hash }`
   * pair. Returns `{ encrypted: null, hash: null }` when empty; throws on invalid non-empty input.
   */
  seal: (recordId: string, raw: string | null | undefined) => SealedFieldValue;
  /**
   * Supplies the SQL candidates and the required plaintext check for an already validated query.
   */
  lookup: (raw: string) => BlindIndexLookup;
  /**
   * Decrypts a versioned ciphertext payload back to plaintext (`null` when ciphertext is `null`).
   */
  unseal: (recordId: string, encrypted: string | null) => string | null;
  /**
   * Decrypts and masks ciphertext for list/detail display. Fails closed to `null` and invokes
   * `onDecryptError` when decryption fails (e.g. missing legacy key during misconfigured rotation).
   */
  maskFromCiphertext: (recordId: string, encrypted: string | null) => string | null;
  /** Authenticates a stored value and computes its current ciphertext and index. */
  refresh: (recordId: string, encrypted: string) => { encrypted: string; hash: string };
  /** Masks an already-decrypted plaintext value. */
  mask: (plaintext: string | null) => string | null;
}

/**
 * Binds normalization, validation, AES-256-GCM encryption, domain-separated HMAC-SHA256 blind
 * indexing, and display masking into a single cohesive PII field codec so paired columns
 * (`*Encrypted` + `*Hash`) and blind-index scope strings can never drift across callers.
 */
export function createEncryptedSearchableField(
  options: CreateEncryptedSearchableFieldOptions,
): EncryptedSearchableField {
  const {
    keyRing,
    context,
    blindIndexContext,
    normalize,
    validate,
    invalidMessage,
    createValidationError = (msg) => new SearchableFieldValidationError(msg),
    mask,
    onDecryptError,
  } = options;

  function seal(recordId: string, raw: string | null | undefined): SealedFieldValue {
    if (raw === null || raw === undefined || raw.trim() === "") {
      return { encrypted: null, hash: null };
    }
    const normalized = normalize(raw);
    if (!validate(normalized)) {
      throw createValidationError(invalidMessage);
    }
    return {
      encrypted: encryptField(normalized, keyRing, { ...context, recordId }),
      hash: computeBlindIndex(normalized, keyRing, blindIndexContext),
    };
  }

  function unseal(recordId: string, encrypted: string | null): string | null {
    return encrypted === null ? null : decryptField(encrypted, keyRing, { ...context, recordId });
  }

  function readForDisplayOrLookup(recordId: string, encrypted: string | null): string | null {
    try {
      return unseal(recordId, encrypted);
    } catch (error) {
      if (!(error instanceof FieldCryptoError)) throw error;
      onDecryptError?.(error, recordId);
      return null;
    }
  }

  return {
    seal,
    unseal,
    lookup(raw) {
      const normalized = normalize(raw);
      return {
        candidates: computeBlindIndexCandidates(normalized, keyRing, blindIndexContext),
        matches: (recordId, ciphertext) => {
          const value = readForDisplayOrLookup(recordId, ciphertext);
          return value !== null && normalize(value) === normalized;
        },
      };
    },
    maskFromCiphertext: (recordId, encrypted) => mask(readForDisplayOrLookup(recordId, encrypted)),
    refresh(recordId, encrypted) {
      const recordContext = { ...context, recordId };
      const plaintext = decryptField(encrypted, keyRing, recordContext);
      // Existing values can predate today's input rules. Rotation preserves the stored plaintext.
      return {
        encrypted: isCurrentFieldCiphertext(encrypted, keyRing)
          ? encrypted
          : encryptField(plaintext, keyRing, recordContext),
        hash: computeBlindIndex(normalize(plaintext), keyRing, blindIndexContext),
      };
    },
    mask,
  };
}
