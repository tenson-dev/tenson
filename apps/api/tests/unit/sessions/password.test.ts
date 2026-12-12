import { argon2, timingSafeEqual } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { hashPassword, verifyPassword } from "../../../src/modules/sessions/password";

vi.mock(import("node:crypto"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    argon2: vi.fn(original.argon2),
    timingSafeEqual: vi.fn(original.timingSafeEqual),
  };
});

afterEach(() => vi.resetAllMocks());

describe("Argon2id passwords", () => {
  const password = "a test passphrase with 中文";

  it("stores a salted PHC hash and compares fixed-length tags in constant time", async () => {
    const hash = await hashPassword(password);

    expect(hash).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/,
    );
    expect(await hashPassword(password)).not.toBe(hash);
    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword(`${password}!`, hash)).toBe(false);
    expect(timingSafeEqual).toHaveBeenCalledTimes(2);
  });

  it("rejects changed tags, unsupported parameters, and invalid PHC values", async () => {
    const hash = await hashPassword(password);
    const tagOffset = hash.lastIndexOf("$") + 1;
    const replacement = hash[tagOffset] === "A" ? "B" : "A";
    const alteredTag = hash.slice(0, tagOffset) + replacement + hash.slice(tagOffset + 1);

    for (const alteredHash of [
      alteredTag,
      hash.replace("m=19456", "m=2147483647"),
      hash.replace("argon2id", "argon2i"),
      hash.replace("v=19", "v=16"),
      `${hash}=`,
      "invalid",
    ]) {
      expect(await verifyPassword(password, alteredHash)).toBe(false);
    }
  });

  it("derives and compares one full-cost tag when the User has no password hash", async () => {
    expect(await verifyPassword(password, undefined)).toBe(false);
    expect(argon2).toHaveBeenCalledExactlyOnceWith(
      "argon2id",
      expect.objectContaining({ memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 }),
      expect.any(Function),
    );
    expect(timingSafeEqual).toHaveBeenCalledTimes(1);
  });

  it("limits hashing and verification together to four concurrent derivations", async () => {
    const gate = Promise.withResolvers<void>();
    let active = 0;
    let peak = 0;
    const mockedArgon2 = vi.mocked(argon2);
    mockedArgon2.mockImplementation((_algorithm, { tagLength }, callback) => {
      active++;
      peak = Math.max(peak, active);
      void gate.promise.then(() => {
        active--;
        callback(null, Buffer.alloc(tagLength));
      });
    });

    const operations = Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        index % 2 === 0 ? hashPassword(password) : verifyPassword(password, undefined),
      ),
    );
    try {
      await vi.waitFor(() => expect(peak).toBeGreaterThanOrEqual(4));
    } finally {
      gate.resolve();
      await operations;
    }

    expect(peak).toBe(4);
    expect(argon2).toHaveBeenCalledTimes(8);
  });
});
