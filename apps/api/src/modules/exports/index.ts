import type { Database } from "@workspace/db";
import type { Redis } from "ioredis";

import { createManagedWorkerPool, type QueueRegistry } from "../../lib/bullmq";
import { type ConfigRuntimeReader, createConfigRuntimeReader } from "../configs/service";
import type { RealtimeEventHub } from "../events/hub";
import type { FileStorageService } from "../storage";
import {
  createExportJobsQueueHandle,
  type ExportJobQueuePayload,
  type ExportJobsQueueHandle,
} from "./queue";
import { type ExportDefinitionRegistry } from "./registry";
import { createExportJobsService, type ExportJobsService } from "./service";
import { createExportJobsWorker, type ExportJobsWorkerHandle } from "./worker";

export {
  type CleanupExpiredExportsInput,
  type CleanupExpiredExportsResult,
  executeExpiredExportsCleanup,
  type RetentionDaysSource,
} from "./cleanup";
export {
  type AnyExportDefinition,
  createExportDefinitionRegistry,
  defineExportDefinition,
  type ExportDefinition,
  type ExportDefinitionRegistry,
} from "./registry";
export { createExportsRoute } from "./route";
export {
  type ExportDownloadUrlResponseDto,
  type ExportJobItemDto,
  type ExportJobListResponseDto,
} from "./schema";
export {
  type ExecuteExportResult,
  resolveExportRetentionDays,
  toExportJobItemDto,
} from "./service";
export { type ExportJobsWorkerHandle } from "./worker";

export interface ExportsModule {
  readonly queue: ExportJobsQueueHandle;
  readonly registry: ExportDefinitionRegistry;
  readonly service: ExportJobsService;
  startWorker: (options?: { concurrency?: number }) => ExportJobsWorkerHandle;
  close: () => Promise<void>;
}

export function createExportsModule(deps: {
  readonly db: Database;
  readonly redis: Redis;
  readonly fileStorage: FileStorageService;
  readonly eventHub: RealtimeEventHub;
  readonly registry: ExportDefinitionRegistry;
  readonly configReader?: ConfigRuntimeReader;
  readonly queueRegistry?: QueueRegistry;
  readonly syncExportMaxRows?: number;
}): ExportsModule {
  const configReader =
    deps.configReader ?? createConfigRuntimeReader({ db: deps.db, redis: deps.redis });
  const queue = createExportJobsQueueHandle(deps.redis, {
    queueRegistry: deps.queueRegistry,
  });
  const service = createExportJobsService({
    db: deps.db,
    fileStorage: deps.fileStorage,
    queue,
    registry: deps.registry,
    syncExportMaxRows: deps.syncExportMaxRows,
  });
  const workerPool = createManagedWorkerPool<ExportJobQueuePayload>();

  return {
    queue,
    registry: deps.registry,
    service,
    startWorker(options) {
      return workerPool.track(
        createExportJobsWorker({
          db: deps.db,
          redis: deps.redis,
          fileStorage: deps.fileStorage,
          eventHub: deps.eventHub,
          registry: deps.registry,
          configReader,
          queueName: queue.queueName,
          prefix: queue.prefix,
          concurrency: options?.concurrency,
        }),
      );
    },
    async close() {
      await workerPool.drainAll();
      await queue.close().catch(() => undefined);
    },
  };
}
