import { serve } from "@hono/node-server";
import { createAuth } from "@workspace/auth/server";

import { createAppWithRuntime } from "./app";
import { loadAndParseApiEnv } from "./env";
import {
  createBackingStores,
  installGracefulShutdown,
  reconcileAndStartWorker,
} from "./lib/bootstrap";
import { createS3ObjectStorageClient } from "./modules/storage";

const env = loadAndParseApiEnv();
const stores = createBackingStores({
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
});

const auth = createAuth({
  db: stores.db,
  redis: stores.redis,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: Array.from(new Set([env.APP_URL, env.BETTER_AUTH_URL])),
  ...(env.trustedProxies ? { trustedProxies: env.trustedProxies } : {}),
  captcha: env.captcha.server,
});

const objectStorage = createS3ObjectStorageClient(env.storage);

const { app, runtime, close } = createAppWithRuntime({
  pool: stores.pool,
  db: stores.db,
  redis: stores.redis,
  auth,
  captchaPublicConfig: env.captcha.publicConfig,
  fieldCryptoKeyRing: env.fieldCryptoKeyRing,
  objectStorage,
  ...(env.trustedProxies ? { trustedProxies: env.trustedProxies } : {}),
});

await reconcileAndStartWorker(runtime.jobsModule, env, { logPrefix: "[api:jobs]" });
const exportWorker = runtime.exportsModule.startWorker();
await exportWorker.waitUntilReady();

const server = serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    console.info(`api listening on http://localhost:${info.port}`);
  },
);

installGracefulShutdown({
  server,
  drainConnections: () => runtime.eventHub.close(),
  closeRuntime: close,
  closeStores: stores.close,
  logPrefix: "[api]",
});
