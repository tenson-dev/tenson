import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import type { Redis } from "ioredis";

import type { MailAlertEnv } from "../env";
import { type ConfigRuntimeReader, createConfigRuntimeReader } from "../modules/configs/service";
import { createRealtimeEventHub, type RealtimeEventHub } from "../modules/events/hub";
import { DEFAULT_SYNC_EXPORT_MAX_ROWS } from "../modules/excel";
import {
  createExportDefinitionRegistry,
  createExportsModule,
  type ExportDefinitionRegistry,
  type ExportJobsWorkerHandle,
  type ExportsModule,
} from "../modules/exports";
import { createJobsModule, type JobsModule } from "../modules/jobs";
import type { JobHandlerRegistry } from "../modules/jobs/registry";
import type { ScheduledJobsWorkerHandle } from "../modules/jobs/worker";
import {
  createFileStorageService,
  createUnconfiguredObjectStorageClient,
  type FileStorageService,
  type ObjectStorageClient,
} from "../modules/storage";
import { createUserExportDefinition } from "../modules/users/export";
import { reconcileAndStartWorker } from "./bootstrap";
import { createQueueRegistry } from "./bullmq";
import { logger } from "./observability";

export interface StartBackgroundWorkersOptions {
  readonly logPrefix?: string;
  /**
   * Whether to start the async Export Jobs BullMQ consumer.
   * Defaults to `fileStorage.isConfigured` so standalone Workers without S3 run Scheduled Jobs only.
   */
  readonly enableExports?: boolean;
  readonly exportConcurrency?: number;
}

export interface StartedBackgroundWorkers {
  readonly scheduledJobsWorker: ScheduledJobsWorkerHandle;
  readonly exportJobsWorker: ExportJobsWorkerHandle | null;
}

export interface BackgroundRuntime {
  readonly objectStorage: ObjectStorageClient;
  readonly fileStorage: FileStorageService;
  readonly configReader: ConfigRuntimeReader;
  readonly eventHub: RealtimeEventHub;
  readonly jobsModule: JobsModule;
  readonly exportsModule: ExportsModule;
  readonly syncExportMaxRows: number;
  startWorkers: (
    env: MailAlertEnv,
    options?: StartBackgroundWorkersOptions,
  ) => Promise<StartedBackgroundWorkers>;
  /**
   * Idempotently drains background resources in canonical order:
   * 1. `exportsModule.close()` — drains in-flight Export Jobs while Redis Pub/Sub is STILL open so
   *    final `export.completed` SSE notifications reach connected replicas
   * 2. `jobsModule.close()` — drains Scheduled Jobs workers and closes registered BullMQ queues
   * 3. `eventHub.close()` — terminates remaining SSE streams and quits Redis Pub/Sub
   * 4. `objectStorage.close()` — destroys S3 HTTP agent sockets
   */
  close: () => Promise<void>;
}

export interface CreateBackgroundRuntimeDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly objectStorage?: ObjectStorageClient;
  readonly fileStorage?: FileStorageService;
  readonly configReader?: ConfigRuntimeReader;
  readonly eventHub?: RealtimeEventHub;
  readonly jobHandlerRegistry?: JobHandlerRegistry;
  readonly exportRegistry?: ExportDefinitionRegistry;
  readonly jobsModule?: JobsModule;
  readonly exportsModule?: ExportsModule;
  readonly syncExportMaxRows?: number;
}

/**
 * Single composition root for background infrastructure shared by `apps/api` (`index.ts`),
 * standalone Worker (`worker.ts`), and integration test harness (`harness.ts`).
 */
export function createBackgroundRuntime(deps: CreateBackgroundRuntimeDeps): BackgroundRuntime {
  const objectStorage = deps.objectStorage ?? createUnconfiguredObjectStorageClient();
  const configReader =
    deps.configReader ?? createConfigRuntimeReader({ db: deps.db, redis: deps.redis });
  const fileStorage =
    deps.fileStorage ?? createFileStorageService({ db: deps.db, storage: objectStorage });
  const eventHub = deps.eventHub ?? createRealtimeEventHub({ redis: deps.redis });
  const queueRegistry = deps.jobsModule?.queueRegistry ?? createQueueRegistry();
  const syncExportMaxRows = deps.syncExportMaxRows ?? DEFAULT_SYNC_EXPORT_MAX_ROWS;

  const exportRegistry =
    deps.exportRegistry ??
    createExportDefinitionRegistry([
      createUserExportDefinition({
        db: deps.db,
        fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
      }),
    ]);

  const jobsModule =
    deps.jobsModule ??
    createJobsModule({
      db: deps.db,
      redis: deps.redis,
      objectStorage,
      fileStorage,
      configReader,
      queueRegistry,
      jobHandlerRegistry: deps.jobHandlerRegistry,
    });

  const exportsModule =
    deps.exportsModule ??
    createExportsModule({
      db: deps.db,
      redis: deps.redis,
      fileStorage,
      eventHub,
      registry: exportRegistry,
      configReader,
      queueRegistry: jobsModule.queueRegistry,
      syncExportMaxRows,
    });

  let closePromise: Promise<void> | null = null;

  return {
    objectStorage,
    fileStorage,
    configReader,
    eventHub,
    jobsModule,
    exportsModule,
    syncExportMaxRows,
    async startWorkers(
      env: MailAlertEnv,
      options?: StartBackgroundWorkersOptions,
    ): Promise<StartedBackgroundWorkers> {
      const logPrefix = options?.logPrefix ?? "[worker]";
      const scheduledJobsWorker = await reconcileAndStartWorker(jobsModule, env, { logPrefix });

      const shouldStartExports = options?.enableExports ?? fileStorage.isConfigured;
      let exportJobsWorker: ExportJobsWorkerHandle | null = null;
      if (shouldStartExports) {
        exportJobsWorker = exportsModule.startWorker({
          concurrency: options?.exportConcurrency,
        });
        await exportJobsWorker.waitUntilReady();
        logger.info(
          { scope: logPrefix },
          `${logPrefix} Export Jobs Worker ready and listening for export-jobs`,
        );
      } else {
        logger.info(
          { scope: logPrefix },
          `${logPrefix} S3 storage not configured; running Scheduled Jobs Worker only`,
        );
      }

      return { scheduledJobsWorker, exportJobsWorker };
    },
    close(): Promise<void> {
      if (!closePromise) {
        closePromise = (async () => {
          await exportsModule.close().catch((error) => {
            logger.error(
              { scope: "[runtime]", err: error },
              "[runtime] error closing ExportsModule",
            );
          });
          await jobsModule.close().catch((error) => {
            logger.error({ scope: "[runtime]", err: error }, "[runtime] error closing JobsModule");
          });
          await eventHub.close().catch((error) => {
            logger.error(
              { scope: "[runtime]", err: error },
              "[runtime] error closing SSE event hub",
            );
          });
          objectStorage.close();
        })();
      }
      return closePromise;
    },
  };
}
