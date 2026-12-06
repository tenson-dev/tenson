import { describe, expect, it } from "vitest";

import {
  computeBlindIndex,
  createFieldCryptoKeyRing,
  decryptField,
  encryptField,
  FieldCryptoError,
  parseLegacyEncryptionKeys,
} from "./crypto";
import { createEncryptedSearchableField, SearchableFieldValidationError } from "./searchable-field";

const KEY_V1 = "1111111111111111111111111111111111111111111111111111111111111111";
const KEY_V2 = "2222222222222222222222222222222222222222222222222222222222222222";
const BLIND_KEY = "3333333333333333333333333333333333333333333333333333333333333333";

describe("Spec 05-01 — AES-256-GCM field encryption, key rotation & HMAC-SHA256 blind index", () => {
  it("encrypts with fresh random IVs and round-trips UTF-8 plaintext cleanly", () => {
    const ring = createFieldCryptoKeyRing({ primaryKeyHex: KEY_V1, primaryVersion: "v1" });

    const cipher1 = encryptField("13812348888", ring);
    const cipher2 = encryptField("13812348888", ring);

    expect(cipher1.startsWith("v1:")).toBe(true);
    expect(cipher2.startsWith("v1:")).toBe(true);
    expect(cipher1).not.toBe(cipher2);
    expect(cipher1).not.toContain("13812348888");
    expect(decryptField(cipher1, ring)).toBe("13812348888");
    expect(decryptField(cipher2, ring)).toBe("13812348888");
  });

  it("rejects tampered ciphertext, auth tag, IV, or swapped version AAD", () => {
    const ring = createFieldCryptoKeyRing({
      primaryKeyHex: KEY_V2,
      primaryVersion: "v2",
      legacyKeys: { v1: KEY_V1 },
    });

    const encrypted = encryptField("13900001111", ring);
    const [version, iv, tag, ciphertext] = encrypted.split(":") as [string, string, string, string];

    const flipFirstChar = (segment: string) =>
      `${segment[0] === "A" ? "B" : "A"}${segment.slice(1)}`;

    expect(() =>
      decryptField(`${version}:${iv}:${tag}:${flipFirstChar(ciphertext)}`, ring),
    ).toThrow(FieldCryptoError);
    expect(() =>
      decryptField(`${version}:${iv}:${flipFirstChar(tag)}:${ciphertext}`, ring),
    ).toThrow(FieldCryptoError);
    expect(() =>
      decryptField(`${version}:${flipFirstChar(iv)}:${tag}:${ciphertext}`, ring),
    ).toThrow(FieldCryptoError);
    // Version prefix is bound via AAD, so relabeling v2 -> v1 fails auth
    expect(() => decryptField(`v1:${iv}:${tag}:${ciphertext}`, ring)).toThrow(FieldCryptoError);
    expect(() => decryptField("malformed-payload", ring)).toThrow(FieldCryptoError);
  });

  it("supports zero-downtime key rotation by decrypting v1 payloads after promoting v2", () => {
    const v1Ring = createFieldCryptoKeyRing({
      primaryKeyHex: KEY_V1,
      primaryVersion: "v1",
      blindIndexKeyHex: BLIND_KEY,
    });
    const oldCipher = encryptField("13699998888", v1Ring);

    const rotatedRing = createFieldCryptoKeyRing({
      primaryKeyHex: KEY_V2,
      primaryVersion: "v2",
      legacyKeys: parseLegacyEncryptionKeys(`v1:${KEY_V1}`),
      blindIndexKeyHex: BLIND_KEY,
    });
    const newCipher = encryptField("13699998888", rotatedRing);

    expect(oldCipher.startsWith("v1:")).toBe(true);
    expect(newCipher.startsWith("v2:")).toBe(true);
    expect(decryptField(oldCipher, rotatedRing)).toBe("13699998888");
    expect(decryptField(newCipher, rotatedRing)).toBe("13699998888");
  });

  it("computes deterministic, domain-separated HMAC-SHA256 blind indexes", () => {
    const ring = createFieldCryptoKeyRing({
      primaryKeyHex: KEY_V1,
      blindIndexKeyHex: BLIND_KEY,
    });

    const hashA = computeBlindIndex("13812348888", ring, "user.phone");
    const hashB = computeBlindIndex(" 13812348888 ", ring, "user.phone");
    const hashOtherScope = computeBlindIndex("13812348888", ring, "other.phone");

    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashOtherScope);
  });

  it("seals, blind-indexes, unseals, and safely masks values via createEncryptedSearchableField", () => {
    const ring = createFieldCryptoKeyRing({
      primaryKeyHex: KEY_V1,
      blindIndexKeyHex: BLIND_KEY,
    });
    const wrongRing = createFieldCryptoKeyRing({
      primaryKeyHex: KEY_V2,
      blindIndexKeyHex: BLIND_KEY,
    });
    const decryptErrors: Array<{ meta?: Record<string, unknown> }> = [];

    const phoneField = createEncryptedSearchableField({
      keyRing: ring,
      blindIndexContext: "user.phone",
      normalize: (raw) => raw.replace(/[\s-]/g, ""),
      validate: (normalized) => /^1[3-9]\d{9}$/.test(normalized),
      invalidMessage: "Invalid phone",
      mask: (value) => (value ? `${value.slice(0, 3)}****${value.slice(-4)}` : null),
      onMaskDecryptError: (_error, meta) => decryptErrors.push({ meta }),
    });

    expect(phoneField.seal(null)).toEqual({ encrypted: null, hash: null });
    expect(phoneField.seal("   ")).toEqual({ encrypted: null, hash: null });
    expect(() => phoneField.seal("12345")).toThrow(SearchableFieldValidationError);

    const sealed = phoneField.seal(" 138-1234-8888 ");
    expect(sealed.encrypted).not.toBeNull();
    expect(sealed.hash).toBe(phoneField.blindIndex("138 1234 8888"));
    expect(phoneField.blindIndex("not-a-phone")).toBeNull();
    expect(phoneField.unseal(sealed.encrypted)).toBe("13812348888");
    expect(phoneField.maskFromCiphertext(sealed.encrypted)).toBe("138****8888");

    // Corrupt or wrong-key ciphertext fails closed to null on maskFromCiphertext and reports error
    const wrongCipher = encryptField("13812348888", wrongRing);
    expect(phoneField.maskFromCiphertext(wrongCipher, { userId: "u-1" })).toBeNull();
    expect(decryptErrors).toEqual([{ meta: { userId: "u-1" } }]);
  });
});
