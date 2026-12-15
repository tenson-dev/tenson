import {
  computeBlindIndex,
  computeBlindIndexCandidates,
  createEncryptedSearchableField,
  createFieldCryptoKeyRing,
  decryptField,
  encryptField,
  FieldCryptoError,
  parseLegacyEncryptionKeys,
  SearchableFieldValidationError,
} from "@workspace/db";
import { describe, expect, it } from "vitest";

const KEY_V1 = "11".repeat(32);
const KEY_V2 = "22".repeat(32);
const BLIND_KEY = "33".repeat(32);
const CONTEXT = { table: "sys_users", column: "phone_encrypted", recordId: "user-1" };
const PHONE = "+8613812348888";
const HISTORICAL_CIPHERTEXT = "v1:AAAAAAAAAAAAAAAA:Z5mmOZrHVo_bkZe9hVtVZA:7_IoVtKXrKsyLoU948o";

describe("Record-bound field encryption and blind index rotation", () => {
  it("authenticates the table, column and stable record ID", () => {
    const ring = createFieldCryptoKeyRing({ primaryKeyHex: KEY_V1 });
    const ciphertext = encryptField(PHONE, ring, CONTEXT);

    expect(decryptField(ciphertext, ring, CONTEXT)).toBe(PHONE);
    for (const context of [
      { ...CONTEXT, table: "other_users" },
      { ...CONTEXT, column: "other_phone" },
      { ...CONTEXT, recordId: "user-2" },
    ]) {
      expect(() => decryptField(ciphertext, ring, context)).toThrow(FieldCryptoError);
    }
  });

  it("uses fresh IVs and rejects tampered ciphertext, tag, IV and format", () => {
    const ring = createFieldCryptoKeyRing({
      primaryKeyHex: KEY_V2,
      primaryVersion: "v2",
      legacyKeys: { v1: KEY_V2 },
    });

    const encrypted = encryptField(PHONE, ring, CONTEXT);
    expect(encrypted).toMatch(/^v2:aad1:/);
    expect(encrypted).not.toBe(encryptField(PHONE, ring, CONTEXT));
    expect(encrypted).not.toContain(PHONE);

    const parts = encrypted.split(":");
    for (const index of [2, 3, 4]) {
      const tampered = parts.slice();
      const segment = tampered[index]!;
      tampered[index] = (segment[0] === "A" ? "B" : "A") + segment.slice(1);
      expect(() => decryptField(tampered.join(":"), ring, CONTEXT)).toThrow(FieldCryptoError);
    }
    expect(() => decryptField(encrypted.replace("v2:", "v1:"), ring, CONTEXT)).toThrow(
      FieldCryptoError,
    );
    expect(() => decryptField(encrypted.replace(":aad1:", ":"), ring, CONTEXT)).toThrow(
      FieldCryptoError,
    );
    expect(() => decryptField("malformed-payload", ring, CONTEXT)).toThrow(FieldCryptoError);
  });

  it("reads historical version-only AAD during promotion and can retire the format", () => {
    const v1 = createFieldCryptoKeyRing({ primaryKeyHex: KEY_V1 });
    const oldContextual = encryptField(PHONE, v1, CONTEXT);
    const options = {
      primaryKeyHex: KEY_V2,
      primaryVersion: "v2",
      legacyKeys: parseLegacyEncryptionKeys(`v1:${KEY_V1}`),
    };
    const promoted = createFieldCryptoKeyRing(options);
    expect(decryptField(HISTORICAL_CIPHERTEXT, promoted, CONTEXT)).toBe(PHONE);
    expect(decryptField(oldContextual, promoted, CONTEXT)).toBe(PHONE);

    const retired = createFieldCryptoKeyRing({ ...options, allowLegacyFormats: false });
    expect(() => decryptField(HISTORICAL_CIPHERTEXT, retired, CONTEXT)).toThrow(FieldCryptoError);
    const rewritten = encryptField(PHONE, promoted, CONTEXT);
    expect(decryptField(rewritten, retired, CONTEXT)).toBe(PHONE);
  });

  it("looks up both key versions and their configured widths across promotion", () => {
    const old = { version: "v1", bits: 9, keyHex: BLIND_KEY };
    const next = { version: "v2", bits: 20, keyHex: KEY_V2 };
    const makeRing = (primary: typeof old, secondary: typeof old) =>
      createFieldCryptoKeyRing({
        primaryKeyHex: KEY_V1,
        blindIndexKeyHex: primary.keyHex,
        blindIndexVersion: primary.version,
        blindIndexBits: primary.bits,
        secondaryBlindIndex: secondary,
        allowLegacyFormats: false,
      });
    const before = makeRing(old, next);
    const after = makeRing(next, old);
    const oldIndex = computeBlindIndex(PHONE, before, "user.phone");
    const newIndex = computeBlindIndex(PHONE, after, "user.phone");

    expect(oldIndex).toMatch(/^v1:9:[0-9a-f]{2}[08]0$/);
    expect(newIndex).toMatch(/^v2:20:[0-9a-f]{5}0$/);
    expect(computeBlindIndex(PHONE, before, "other.phone")).not.toBe(oldIndex);
    expect(computeBlindIndexCandidates(` ${PHONE} `, before, "user.phone")).toEqual([
      oldIndex,
      newIndex,
    ]);
    expect(computeBlindIndexCandidates(PHONE, after, "user.phone")).toEqual([newIndex, oldIndex]);
  });

  it("keeps key material immutable after constructing the ring", () => {
    const ring = createFieldCryptoKeyRing({ primaryKeyHex: KEY_V1, blindIndexKeyHex: BLIND_KEY });
    const ciphertext = encryptField(PHONE, ring, CONTEXT);
    const index = computeBlindIndex(PHONE, ring, "user.phone");

    expect(Reflect.set(ring, "currentVersion", "v2")).toBe(false);
    expect(Reflect.set(ring.keys, "v1", ring.blindIndexes[0].key)).toBe(false);
    expect(Reflect.set(ring.blindIndexes[0], "bits", 32)).toBe(false);
    expect(Reflect.set(ring.blindIndexes, "0", null)).toBe(false);
    (ring.keys.v1!.export() as Buffer).fill(0);
    (ring.blindIndexes[0].key.export() as Buffer).fill(0);
    expect(decryptField(ciphertext, ring, CONTEXT)).toBe(PHONE);
    expect(computeBlindIndex(PHONE, ring, "user.phone")).toBe(index);
  });

  it("seals, authenticates and masks a phone while checking lookup candidates against plaintext", () => {
    const ring = createFieldCryptoKeyRing({ primaryKeyHex: KEY_V1, blindIndexKeyHex: BLIND_KEY });
    const decryptErrors: string[] = [];
    const field = createEncryptedSearchableField({
      keyRing: ring,
      context: CONTEXT,
      blindIndexContext: "user.phone",
      normalize: (raw) => raw.replace(/[\s-]/g, ""),
      validate: (normalized) => /^\+861[3-9]\d{9}$/.test(normalized),
      invalidMessage: "Invalid phone",
      mask: (value) => (value ? `${value.slice(0, 6)}****${value.slice(-4)}` : null),
      onDecryptError: (_error, id) => decryptErrors.push(id),
    });

    expect(field.seal("user-1", null)).toEqual({ encrypted: null, hash: null });
    expect(field.seal("user-1", "   ")).toEqual({ encrypted: null, hash: null });
    expect(() => field.seal("user-1", "12345")).toThrow(SearchableFieldValidationError);

    const sealed = field.seal("user-1", "+86 138-1234-8888");
    const lookup = field.lookup(PHONE);
    expect(lookup.candidates).toContain(sealed.hash);
    expect(lookup.matches("user-1", sealed.encrypted)).toBe(true);
    expect(field.lookup("+8613812348889").matches("user-1", sealed.encrypted)).toBe(false);
    expect(field.unseal("user-1", sealed.encrypted)).toBe(PHONE);
    expect(field.maskFromCiphertext("user-1", sealed.encrypted)).toBe("+86138****8888");
    expect(field.maskFromCiphertext("user-2", sealed.encrypted)).toBeNull();
    expect(decryptErrors).toEqual(["user-2"]);
  });
});
