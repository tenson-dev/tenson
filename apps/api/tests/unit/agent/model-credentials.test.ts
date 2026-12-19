import { createFieldCryptoKeyRing, FieldCryptoError } from "@workspace/db";
import { expect, it } from "vitest";

import {
  decryptCredential,
  encryptCredential,
} from "../../../src/modules/agent/models/credentials";

it("only accepts credentials authenticated for the selected model connection, even during legacy User migrations", () => {
  const ring = createFieldCryptoKeyRing({
    primaryKeyHex: "11".repeat(32),
    allowLegacyFormats: true,
  });
  const sealed = encryptCredential("test-provider-key", "first", ring);
  expect(decryptCredential(sealed, "first", ring)).toBe("test-provider-key");
  expect(() => decryptCredential(sealed, "second", ring)).toThrow(FieldCryptoError);

  // Historical User ciphertext from the shared field-crypto fixture has no record binding.
  const unbound = "v1:AAAAAAAAAAAAAAAA:Z5mmOZrHVo_bkZe9hVtVZA:7_IoVtKXrKsyLoU948o";
  expect(() => decryptCredential(unbound, "first", ring)).toThrow(FieldCryptoError);
});
