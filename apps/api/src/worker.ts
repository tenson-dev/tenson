import { loadAndParseWorkerEnv, resolveFieldCryptoKeyRing } from "./env";
import {
  createBackingStores,
  installGracefulShutdown,
  reconcileAndStartWorker,
} from "./lib/bootstrap";
import { createAuthzService } from "./modules/authz/service";
import { createRealtimeEventHub } from "./modules/events/hub";
import { createExportsModule, type ExportsModule } from "./modules/exports";
import { createJobsModule } from "./modules/jobs";
import { createS3ObjectStorageClient, type ObjectStorageClient } from "./modules/storage";

/**
 * Standalone BullMQ Worker process entrypoint.
 * Shares the exact same allowlisted handler registry and execution pipeline as `apps/api`,
 * using the isolated Worker env profile (no HTTP Auth/Turnstile secrets required; optional S3
 * and field-crypto keys enable the async Export Jobs consumer alongside Scheduled Jobs).
 */
const env = loadAndParseWorkerEnv();
const stores = createBackingStores({
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
});

const objectStorage: ObjectStorageClient | null = env.storage
  ? createS3ObjectStorageClient(env.storage)
  : null;

const jobsModule = createJobsModule({
  db: stores.db,
  redis: stores.redis,
  ...(objectStorage ? { objectStorage } : {}),
});

await reconcileAndStartWorker(jobsModule, env, { logPrefix: "[worker]" });

let eventHub: ReturnType<typeof createRealtimeEventHub> | null = null;
let exportsModule: ExportsModule | null = null;

if (objectStorage) {
  eventHub = createRealtimeEventHub({ redis: stores.redis });
  const authzService = createAuthzService(stores.db, stores.redis);
  const fieldCryptoKeyRing = resolveFieldCryptoKeyRing(env.fieldCryptoKeyRing);
  exportsModule = createExportsModule({
    db: stores.db,
    redis: stores.redis,
    authzService,
    fieldCryptoKeyRing,
    objectStorage,
    eventHub,
    queueRegistry: jobsModule.queueRegistry,
  });
  const exportWorker = exportsModule.startWorker();
  await exportWorker.waitUntilReady();
  console.info("[worker] Export Jobs Worker ready and listening for export-jobs");
} else {
  console.info("[worker] S3 storage not configured; running Scheduled Jobs Worker only");
}

console.info("[worker] Scheduled Jobs Worker ready and listening for jobs");

installGracefulShutdown({
  closeRuntime: async () => {
    await exportsModule?.close().catch((error) => {
      console.error("[worker] error closing ExportsModule", error);
    });
    await eventHub?.close().catch((error) => {
      console.error("[worker] error closing RealtimeEventHub", error);
    });
    await jobsModule.close();
    objectStorage?.close();
  },
  closeStores: stores.close,
  logPrefix: "[worker]",
});
