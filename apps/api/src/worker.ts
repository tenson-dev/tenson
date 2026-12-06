import { loadAndParseWorkerEnv } from "./env";
import {
  createBackingStores,
  installGracefulShutdown,
  reconcileAndStartWorker,
} from "./lib/bootstrap";
import { createJobsModule } from "./modules/jobs";

/**
 * Standalone BullMQ Worker process entrypoint.
 * Shares the exact same allowlisted handler registry and execution pipeline as `apps/api`,
 * using the isolated Worker env profile (no HTTP Auth/Turnstile/Field-Crypto secrets required).
 */
const env = loadAndParseWorkerEnv();
const stores = createBackingStores({
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
});
const jobsModule = createJobsModule({ db: stores.db, redis: stores.redis });

await reconcileAndStartWorker(jobsModule, env, { logPrefix: "[worker]" });
console.info("[worker] Scheduled Jobs Worker ready and listening for jobs");

installGracefulShutdown({
  closeRuntime: () => jobsModule.close(),
  closeStores: stores.close,
  logPrefix: "[worker]",
});
