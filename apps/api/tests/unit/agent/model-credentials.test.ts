import { createFieldCryptoKeyRing, FieldCryptoError } from "@tenson/db";
import { expect, it } from "vitest";

import {
  decryptCredential,
  encryptCredential,
} from "../../../src/modules/agent/models/credentials";

it("only accepts credentials authenticated for the selected model connection", () => {
  const ring = createFieldCryptoKeyRing({
    primaryKeyHex: "11".repeat(32),
  });
  const sealed = encryptCredential("test-provider-key", "first", ring);
  expect(decryptCredential(sealed, "first", ring)).toBe("test-provider-key");
  expect(() => decryptCredential(sealed, "second", ring)).toThrow(FieldCryptoError);

  // A ciphertext without a record binding must be rejected even with a known key.
  const unbound = "v1:AAAAAAAAAAAAAAAA:Z5mmOZrHVo_bkZe9hVtVZA:7_IoVtKXrKsyLoU948o";
  expect(() => decryptCredential(unbound, "first", ring)).toThrow(FieldCryptoError);
});
