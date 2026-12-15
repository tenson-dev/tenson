import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { decryptField, encryptField, type FieldCryptoKeyRing } from "@workspace/db";

function webhookSecretContext(subscriptionId: number) {
  return {
    table: "sys_webhook_subscriptions",
    column: "secret_encrypted",
    recordId: String(subscriptionId),
  } as const;
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

export function maskWebhookSecret(secret: string): string {
  return `whsec_****${secret.slice(-4)}`;
}

export function encryptWebhookSecret(
  secret: string,
  subscriptionId: number,
  keyRing: FieldCryptoKeyRing,
): string {
  return encryptField(secret, keyRing, webhookSecretContext(subscriptionId));
}

export function decryptWebhookSecret(
  encrypted: string,
  subscriptionId: number,
  keyRing: FieldCryptoKeyRing,
): string {
  return decryptField(encrypted, keyRing, webhookSecretContext(subscriptionId));
}

export function signWebhookPayload(
  secret: string,
  timestampSeconds: number,
  rawBody: string,
): string {
  const digest = createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`)
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  signatureHeader: string,
  rawBody: string,
  options?: { nowMs?: number; toleranceSeconds?: number },
): boolean {
  const parts = new Map<string, string>();
  for (const segment of signatureHeader.split(",")) {
    const [k, v] = segment.trim().split("=");
    if (k && v) parts.set(k, v);
  }
  const tsRaw = parts.get("t");
  const sigHex = parts.get("v1");
  if (!tsRaw || !sigHex || !/^\d+$/.test(tsRaw) || !/^[0-9a-f]{64}$/i.test(sigHex)) {
    return false;
  }
  const timestampSeconds = Number(tsRaw);
  const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const tolerance = options?.toleranceSeconds ?? 300;
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) return false;

  const expected = createHmac("sha256", secret).update(`${timestampSeconds}.${rawBody}`).digest();
  const actual = Buffer.from(sigHex, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
