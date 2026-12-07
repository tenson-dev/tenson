import { loadAndParseWorkerEnv, resolveFieldCryptoKeyRing } from "./env";
import { createBackgroundRuntime } from "./lib/background-runtime";
import { createBackingStores, installGracefulShutdown } from "./lib/bootstrap";
import { createS3ObjectStorageClient } from "./modules/storage";

/**
 * Standalone BullMQ Worker process entrypoint.
 * Shares the exact same `createBackgroundRuntime` composition root and graceful shutdown
 * sequence as `apps/api`, using the isolated Worker env profile (no HTTP Auth/Turnstile secrets
 * required; optional S3 and field-crypto keys enable async Export Jobs alongside Scheduled Jobs).
 */
const env = loadAndParseWorkerEnv();
const stores = createBackingStores({
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
});

const objectStorage = env.storage ? createS3ObjectStorageClient(env.storage) : undefined;
const fieldCryptoKeyRing = resolveFieldCryptoKeyRing(env.fieldCryptoKeyRing, {
  // When S3 is not configured on a Scheduled-Jobs-only Worker, Export Jobs are disabled so a dev ring is never used.
  allowDevFallback: !env.storage,
});

const background = createBackgroundRuntime({
  db: stores.db,
  redis: stores.redis,
  fieldCryptoKeyRing,
  objectStorage,
});

await background.startWorkers(env, { logPrefix: "[worker]" });
console.info("[worker] Scheduled Jobs Worker ready and listening for jobs");

installGracefulShutdown({
  closeRuntime: background.close,
  closeStores: stores.close,
  logPrefix: "[worker]",
});
