import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import type { Redis } from "ioredis";

import type { AuthzService } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import type { QueueRegistry } from "../jobs/queue";
import type { ObjectStorageClient } from "../storage";
import { createExportJobsQueueHandle, type ExportJobsQueueHandle } from "./queue";
import { createExportJobsService, type ExportJobsService } from "./service";
import { createExportJobsWorker, type ExportJobsWorkerHandle } from "./worker";

export {
  type CleanupExpiredExportsInput,
  type CleanupExpiredExportsResult,
  executeExpiredExportsCleanup,
  type RetentionDaysSource,
} from "./cleanup";
export { createExportsRoute } from "./route";
export {
  type ExportDownloadUrlResponseDto,
  type ExportJobItemDto,
  type ExportJobListResponseDto,
} from "./schema";
export { resolveExportRetentionDays, toExportJobItemDto } from "./service";
export { type ExportJobsWorkerHandle } from "./worker";

export interface ExportsModule {
  readonly queue: ExportJobsQueueHandle;
  readonly service: ExportJobsService;
  startWorker: (options?: { concurrency?: number }) => ExportJobsWorkerHandle;
  close: () => Promise<void>;
}

export function createExportsModule(deps: {
  readonly db: Database;
  readonly redis: Redis;
  readonly authzService: AuthzService;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly objectStorage: ObjectStorageClient;
  readonly eventHub: RealtimeEventHub;
  readonly queueRegistry?: QueueRegistry;
}): ExportsModule {
  const queue = createExportJobsQueueHandle(deps.redis, {
    queueRegistry: deps.queueRegistry,
  });
  const service = createExportJobsService({
    db: deps.db,
    storage: deps.objectStorage,
    queue,
  });
  const activeWorkers = new Set<ExportJobsWorkerHandle>();

  return {
    queue,
    service,
    startWorker(options) {
      const rawHandle = createExportJobsWorker({
        db: deps.db,
        redis: deps.redis,
        authzService: deps.authzService,
        fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
        objectStorage: deps.objectStorage,
        eventHub: deps.eventHub,
        queueName: queue.queueName,
        prefix: queue.prefix,
        concurrency: options?.concurrency,
      });

      const tracked: ExportJobsWorkerHandle = {
        worker: rawHandle.worker,
        waitUntilReady: () => rawHandle.waitUntilReady(),
        async close() {
          activeWorkers.delete(tracked);
          await rawHandle.close();
        },
      };
      activeWorkers.add(tracked);
      return tracked;
    },
    async close() {
      const workersToDrain = Array.from(activeWorkers);
      activeWorkers.clear();
      await Promise.allSettled(workersToDrain.map((w) => w.close()));
      await queue.close().catch(() => undefined);
    },
  };
}
