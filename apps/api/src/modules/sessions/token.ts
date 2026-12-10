import { createHmac, randomBytes } from "node:crypto";

type TokenPurpose = "session" | "password-reset";

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(secret: string, purpose: TokenPurpose, rawToken: string): string {
  return createHmac("sha256", secret).update(`${purpose}:${rawToken}`).digest("hex");
}
