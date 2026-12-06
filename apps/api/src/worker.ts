import { createDb, createDbPool } from "@workspace/db";

import { parseEnv } from "./env";
import { loadWorkspaceEnvFile } from "./lib/env-loader";
import { createMailNotificationAdapterFromEnv, parseEmailRecipients } from "./lib/mail";
import { createRedisClient } from "./lib/redis";
import { createJobsModule } from "./modules/jobs";
import { createJobFailureAlertHandler } from "./modules/jobs/alerts";

/**
 * Standalone BullMQ Worker process entrypoint.
 * Shares the exact same allowlisted handler registry and execution pipeline as `apps/api`,
 * allowing horizontal scale-out into dedicated Worker replicas without touching business code.
 */
loadWorkspaceEnvFile();

const env = parseEnv(process.env);
const pool = createDbPool(env.DATABASE_URL);
const db = createDb(pool);
const redis = createRedisClient(env.REDIS_URL);
const jobsModule = createJobsModule({ db, redis });

try {
  const reconciled = await jobsModule.reconcileSchedulers();
  console.info(
    `[worker] reconciled ${reconciled.upsertedCount} enabled Scheduled Job(s), pruned ${reconciled.removedCount} stale scheduler(s)`,
  );
} catch (error) {
  console.error("[worker] failed to reconcile Scheduled Jobs on startup", error);
}

const mailer = createMailNotificationAdapterFromEnv(env);
const alertRecipients = parseEmailRecipients(env.JOB_ALERT_EMAIL_TO);
const workerHandle = jobsModule.startWorker({
  onFinalFailure: createJobFailureAlertHandler({
    mailer,
    recipients: alertRecipients,
  }),
});
await workerHandle.waitUntilReady();
console.info("[worker] Scheduled Jobs Worker ready and listening for jobs");

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info("[worker] draining active jobs and shutting down...");
  await jobsModule.close();
  await Promise.allSettled([redis.quit(), pool.end()]);
  process.exit(0);
};

process.on("SIGTERM", () => {
  void shutdown();
});
process.on("SIGINT", () => {
  void shutdown();
});
