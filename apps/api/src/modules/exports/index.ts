import type { Database } from "@workspace/db";
import type { PermissionCode } from "@workspace/shared";
import type { Redis } from "ioredis";

import { createManagedWorkerPool, type QueueRegistry } from "../../lib/bullmq";
import type { RealtimeEventHub } from "../events/hub";
import type { Metering } from "../metering/policies";
import type { SettingsReader } from "../settings/reader";
import type { FileStorageService } from "../storage";
import { createExportJobLifecycle, type AgentExportJobListener } from "./lifecycle";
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
} from "./cleanup";
export {
  type AnyExportDefinition,
  createExportDefinitionRegistry,
  defineExportDefinition,
  type ExportDefinition,
  type ExportDefinitionRegistry,
} from "./registry";
export {
  type ExportDownloadUrlResponseDto,
  type ExportJobItemDto,
  type ExportJobListResponseDto,
} from "./schema";
export { type ExecuteExportResult, toExportJobItemDto } from "./service";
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
  readonly settings: SettingsReader;
  readonly queueRegistry: QueueRegistry;
  readonly metering?: Metering;
  readonly onAgentExportJob?: AgentExportJobListener;
  readonly syncExportMaxRows?: number;
  readonly permissionCodes?: readonly PermissionCode[];
}): ExportsModule {
  const queue = createExportJobsQueueHandle(deps.redis, {
    queueRegistry: deps.queueRegistry,
  });
  const lifecycle = createExportJobLifecycle(deps.db, queue, deps.metering, deps.onAgentExportJob);
  const service = createExportJobsService({
    db: deps.db,
    fileStorage: deps.fileStorage,
    lifecycle,
    registry: deps.registry,
    syncExportMaxRows: deps.syncExportMaxRows,
    metering: deps.metering,
  });
  const workerPool = createManagedWorkerPool<ExportJobQueuePayload>();

  return {
    queue,
    registry: deps.registry,
    service,
    startWorker(options) {
      queue.getQueue();
      return workerPool.track(
        createExportJobsWorker({
          db: deps.db,
          redis: deps.redis,
          fileStorage: deps.fileStorage,
          eventHub: deps.eventHub,
          registry: deps.registry,
          permissionCodes: deps.permissionCodes,
          settings: deps.settings,
          lifecycle,
          metering: deps.metering,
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
