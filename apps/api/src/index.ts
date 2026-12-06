import { serve } from "@hono/node-server";
import { type CaptchaConfig, createAuth } from "@workspace/auth/server";
import { createDb, createDbPool } from "@workspace/db";

import { createApp } from "./app";
import { type ApiEnv, createFieldCryptoKeyRingFromEnv, parseEnv } from "./env";
import { loadWorkspaceEnvFile } from "./lib/env-loader";
import { createMailNotificationAdapterFromEnv, parseEmailRecipients } from "./lib/mail";
import { createRedisClient } from "./lib/redis";
import type { PublicCaptchaConfig } from "./modules/auth-config/route";
import { createRealtimeEventHub } from "./modules/events/hub";
import { createJobsModule } from "./modules/jobs";
import { createJobFailureAlertHandler } from "./modules/jobs/alerts";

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
const fieldCryptoKeyRing = createFieldCryptoKeyRingFromEnv(env);
const eventHub = createRealtimeEventHub({ redis });
const jobsModule = createJobsModule({ db, redis });
const app = createApp({
  pool,
  db,
  redis,
  auth,
  captchaPublicConfig: captcha.publicConfig,
  fieldCryptoKeyRing,
  eventHub,
  jobsModule,
  ...(trustedProxies ? { trustedProxies } : {}),
});

try {
  const result = await jobsModule.reconcileSchedulers();
  console.info(
    `[jobs:reconcile] synced ${result.upsertedCount} enabled Scheduled Job(s), pruned ${result.removedCount} stale scheduler(s)`,
  );
} catch (error) {
  console.error("[jobs:reconcile] failed to reconcile Scheduled Jobs on startup", error);
}

const mailer = createMailNotificationAdapterFromEnv(env);
const alertRecipients = parseEmailRecipients(env.JOB_ALERT_EMAIL_TO);
jobsModule.startWorker({
  onFinalFailure: createJobFailureAlertHandler({
    mailer,
    recipients: alertRecipients,
  }),
});

const server = serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    console.info(`api listening on http://localhost:${info.port}`);
  },
);

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  await eventHub.close().catch(() => undefined);
  await jobsModule.close();
  server.close();
  await Promise.allSettled([redis.quit(), pool.end()]);
  process.exit(0);
};

process.on("SIGTERM", () => {
  void shutdown();
});
process.on("SIGINT", () => {
  void shutdown();
});
