import type { Database, FieldCryptoKeyRing } from "@tenson/db";
import type { Redis } from "ioredis";

import { createManagedWorkerPool, type QueueRegistry } from "../../lib/infra/bullmq";
import type { AuthzService } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import type { SettingsReader } from "../settings/reader";
import type { FileStorageService, ObjectStorageClient } from "../storage";
import {
  createImportJobsQueueHandle,
  type ImportJobQueuePayload,
  type ImportJobsQueueHandle,
} from "./queue";
import type { AnyImportDefinition } from "./service";
import { createImportJobsWorker, type ImportJobsWorkerHandle } from "./worker";

export const DEFAULT_ASYNC_IMPORT_THRESHOLD_BYTES = 128 * 1024;

export interface ImportsModule {
  readonly queue: ImportJobsQueueHandle;
  readonly asyncImportThresholdBytes: number;
  startWorker: (options?: { concurrency?: number; batchSize?: number }) => ImportJobsWorkerHandle;
  close: () => Promise<void>;
}

export function createImportsModule(deps: {
  readonly db: Database;
  readonly redis: Redis;
  readonly authzService: AuthzService;
  readonly objectStorage: ObjectStorageClient;
  readonly fileStorage: FileStorageService;
  readonly settings: SettingsReader;
  readonly eventHub: RealtimeEventHub;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly definitions: ReadonlyMap<string, AnyImportDefinition>;
  readonly queueRegistry: QueueRegistry;
  readonly asyncImportThresholdBytes?: number;
}): ImportsModule {
  const queue = createImportJobsQueueHandle(deps.redis, { queueRegistry: deps.queueRegistry });
  const workerPool = createManagedWorkerPool<ImportJobQueuePayload>();
  const asyncImportThresholdBytes = Math.max(
    1,
    deps.asyncImportThresholdBytes ?? DEFAULT_ASYNC_IMPORT_THRESHOLD_BYTES,
  );

  return {
    queue,
    asyncImportThresholdBytes,
    startWorker(options) {
      return workerPool.track(
        createImportJobsWorker({
          db: deps.db,
          redis: deps.redis,
          authzService: deps.authzService,
          objectStorage: deps.objectStorage,
          fileStorage: deps.fileStorage,
          settings: deps.settings,
          eventHub: deps.eventHub,
          fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
          definitions: deps.definitions,
          queueName: queue.queueName,
          prefix: queue.prefix,
          concurrency: options?.concurrency,
          batchSize: options?.batchSize,
        }),
      );
    },
    async close() {
      await workerPool.drainAll();
      await queue.close().catch(() => undefined);
    },
  };
}

export type { ImportJobsWorkerHandle };
