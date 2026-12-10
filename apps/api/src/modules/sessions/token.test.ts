import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { generateToken, hashToken } from "./token";

describe("Session and password reset tokens", () => {
  it("generates distinct 256-bit base64url tokens", () => {
    const first = generateToken();
    const second = generateToken();

    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(first, "base64url")).toHaveLength(32);
    expect(second).not.toBe(first);
  });

  it("uses the purpose and AUTH_SECRET to separate credential hashes", () => {
    const secret = "a sufficiently long secret for testing";
    const rawToken = generateToken();
    const sessionHash = hashToken(secret, "session", rawToken);
    const resetHash = hashToken(secret, "password-reset", rawToken);

    expect(sessionHash).toBe(
      createHmac("sha256", secret).update(`session:${rawToken}`).digest("hex"),
    );
    expect(resetHash).toBe(
      createHmac("sha256", secret).update(`password-reset:${rawToken}`).digest("hex"),
    );
    expect(resetHash).not.toBe(sessionHash);
    expect(hashToken("rotated secret used only in tests", "session", rawToken)).not.toBe(
      sessionHash,
    );
  });
});
