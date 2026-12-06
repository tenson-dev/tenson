import { computeBlindIndex, decryptField, encryptField, type FieldCryptoKeyRing } from "./crypto";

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
  /** Domain-separation scope for HMAC-SHA256 blind index, e.g. `"user.phone"`. */
  blindIndexContext: string;
  normalize: (raw: string) => string;
  validate: (normalized: string) => boolean;
  invalidMessage: string;
  createValidationError?: (message: string) => Error;
  mask: (plaintext: string | null) => string | null;
  onMaskDecryptError?: (error: unknown, meta?: Record<string, unknown>) => void;
}

export interface EncryptedSearchableField {
  /**
   * Normalizes, validates, encrypts, and blind-indexes a PII value into an atomic `{ encrypted, hash }`
   * pair. Returns `{ encrypted: null, hash: null }` when empty; throws on invalid non-empty input.
   */
  seal: (raw: string | null | undefined) => SealedFieldValue;
  /**
   * Computes a domain-separated HMAC-SHA256 blind index for exact equality lookup.
   * Returns `null` when blank or invalid instead of throwing.
   */
  blindIndex: (raw: string | null | undefined) => string | null;
  /**
   * Decrypts a versioned ciphertext payload back to plaintext (`null` when ciphertext is `null`).
   */
  unseal: (encrypted: string | null) => string | null;
  /**
   * Decrypts and masks ciphertext for list/detail display. Fails closed to `null` and invokes
   * `onMaskDecryptError` when decryption fails (e.g. missing legacy key during misconfigured rotation).
   */
  maskFromCiphertext: (encrypted: string | null, meta?: Record<string, unknown>) => string | null;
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
    blindIndexContext,
    normalize,
    validate,
    invalidMessage,
    createValidationError = (msg) => new SearchableFieldValidationError(msg),
    mask,
    onMaskDecryptError,
  } = options;

  function seal(raw: string | null | undefined): SealedFieldValue {
    if (raw === null || raw === undefined || raw.trim() === "") {
      return { encrypted: null, hash: null };
    }
    const normalized = normalize(raw);
    if (!validate(normalized)) {
      throw createValidationError(invalidMessage);
    }
    return {
      encrypted: encryptField(normalized, keyRing),
      hash: computeBlindIndex(normalized, keyRing, blindIndexContext),
    };
  }

  function blindIndex(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined || raw.trim() === "") {
      return null;
    }
    const normalized = normalize(raw);
    if (!validate(normalized)) {
      return null;
    }
    return computeBlindIndex(normalized, keyRing, blindIndexContext);
  }

  function unseal(encrypted: string | null): string | null {
    if (!encrypted) return null;
    return decryptField(encrypted, keyRing);
  }

  function maskFromCiphertext(
    encrypted: string | null,
    meta?: Record<string, unknown>,
  ): string | null {
    if (!encrypted) return null;
    try {
      return mask(unseal(encrypted));
    } catch (error) {
      onMaskDecryptError?.(error, meta);
      return null;
    }
  }

  return {
    seal,
    blindIndex,
    unseal,
    maskFromCiphertext,
    mask,
  };
}
