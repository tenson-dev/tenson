import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/sha";
import type { Redis } from "ioredis";
import { z } from "zod";

import { REDIS_KEY_PREFIXES } from "../lib/redis-namespaces";

const TTL_SECONDS = 300;
const algorithm = "SHA-256";
const keyPrefix = "000";
const keyLength = 32;

const hex = z.string().regex(/^[0-9a-f]+$/u);
export const altchaChallengeSchema = z.strictObject({
  parameters: z.strictObject({
    algorithm: z.literal(algorithm),
    cost: z.literal(1),
    nonce: hex.length(32),
    salt: hex.length(32),
    keyLength: z.literal(keyLength),
    keyPrefix: z.literal(keyPrefix),
    expiresAt: z.int().positive(),
  }),
  signature: hex.length(64),
});

const proofSchema = z.strictObject({
  challenge: altchaChallengeSchema,
  solution: z.strictObject({
    counter: z.int().min(0).max(0xffff_ffff),
    derivedKey: hex.length(2 * keyLength),
    time: z.number().nonnegative().optional(),
  }),
});

export function issueAltchaChallenge(secret: string) {
  return createChallenge({
    algorithm,
    cost: 1,
    keyPrefix,
    keyLength,
    deriveKey,
    expiresAt: Math.floor(Date.now() / 1000) + TTL_SECONDS,
    hmacSignatureSecret: secret,
  }).then((challenge) => altchaChallengeSchema.parse(challenge));
}

export async function verifyAltchaProof(redis: Redis, secret: string, token: string) {
  if (token.length > 2048) return false;
  const payload = decodeProof(token);
  if (!payload) return false;
  const { challenge, solution } = payload;
  const verified = await verifySolution({
    challenge,
    solution,
    deriveKey,
    hmacSignatureSecret: secret,
  });
  if (!verified.verified) return false;
  const remaining = challenge.parameters.expiresAt - Math.floor(Date.now() / 1000);
  if (remaining <= 0 || remaining > TTL_SECONDS) return false;

  // A challenge is spent across both credential routes and across all API replicas.
  return (
    (await redis.set(
      REDIS_KEY_PREFIXES.rateLimit + "altcha:" + challenge.parameters.nonce,
      "1",
      "EX",
      remaining,
      "NX",
    )) === "OK"
  );
}

function decodeProof(token: string) {
  try {
    const json: unknown = JSON.parse(Buffer.from(token, "base64").toString("utf8"));
    const result = proofSchema.safeParse(json);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
