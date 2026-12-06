import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { serve } from "@hono/node-server";
import { type CaptchaConfig, createAuth } from "@workspace/auth/server";
import {
  createDb,
  createDbPool,
  createFieldCryptoKeyRing,
  parseLegacyEncryptionKeys,
} from "@workspace/db";

import { createApp } from "./app";
import { type ApiEnv, parseEnv } from "./env";
import { createRedisClient } from "./lib/redis";
import type { PublicCaptchaConfig } from "./modules/auth-config/route";

function loadWorkspaceEnvFile() {
  const envPath = resolve(import.meta.dirname, "../../../.env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

function resolveCaptchaConfig(env: ApiEnv): {
  server: CaptchaConfig | null;
  publicConfig: PublicCaptchaConfig;
} {
  if (env.CAPTCHA_PROVIDER === "none") {
    return { server: null, publicConfig: { provider: "none", siteKey: null } };
  }
  if (env.CAPTCHA_PROVIDER === "altcha") {
    return {
      server: { provider: "altcha", hmacKey: env.ALTCHA_HMAC_KEY.trim() },
      publicConfig: { provider: "none", siteKey: null },
    };
  }
  const secretKey = env.TURNSTILE_SECRET_KEY.trim();
  if (!secretKey) {
    return { server: null, publicConfig: { provider: "none", siteKey: null } };
  }
  const siteKey = env.TURNSTILE_SITE_KEY.trim() || null;
  return {
    server: { provider: "cloudflare-turnstile", secretKey },
    publicConfig: { provider: "cloudflare-turnstile", siteKey },
  };
}

function parseTrustedProxies(raw: string): string[] | undefined {
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return entries.length > 0 ? entries : undefined;
}

loadWorkspaceEnvFile();

const env = parseEnv(process.env);
const pool = createDbPool(env.DATABASE_URL);
const db = createDb(pool);
const redis = createRedisClient(env.REDIS_URL);
const trustedProxies = parseTrustedProxies(env.TRUSTED_PROXIES);
const captcha = resolveCaptchaConfig(env);
const auth = createAuth({
  db,
  redis,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: Array.from(new Set([env.APP_URL, env.BETTER_AUTH_URL])),
  ...(trustedProxies ? { trustedProxies } : {}),
  captcha: captcha.server,
});
const fieldCryptoKeyRing = createFieldCryptoKeyRing({
  primaryVersion: env.FIELD_ENCRYPTION_KEY_VERSION,
  primaryKeyHex: env.FIELD_ENCRYPTION_KEY,
  legacyKeys: parseLegacyEncryptionKeys(env.FIELD_ENCRYPTION_LEGACY_KEYS),
  blindIndexKeyHex: env.BLIND_INDEX_KEY || undefined,
});
const app = createApp({
  pool,
  db,
  redis,
  auth,
  captchaPublicConfig: captcha.publicConfig,
  fieldCryptoKeyRing,
  ...(trustedProxies ? { trustedProxies } : {}),
});

serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    console.info(`api listening on http://localhost:${info.port}`);
  },
);
