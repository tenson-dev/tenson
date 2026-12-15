import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import type { Redis } from "ioredis";

import { createManagedWorkerPool, type QueueRegistry } from "../../lib/bullmq";
import {
  createWebhookDeliveriesQueueHandle,
  type WebhookDeliveriesQueueHandle,
  type WebhookDeliveryQueuePayload,
} from "./queue";
import { createWebhooksService, type WebhookDispatcher, type WebhooksService } from "./service";
import type { WebhookUrlValidationOptions } from "./ssrf";
import { createWebhookDeliveriesWorker, type WebhookWorkerHandle } from "./worker";

export { createWebhooksRoute, webhooksRouteContracts } from "./route";
export { signWebhookPayload, verifyWebhookSignature } from "./signing";
export { assertSafeWebhookUrl, isBlockedIpAddress, type WebhookUrlValidationOptions } from "./ssrf";
export { type WebhookDispatcher, type WebhooksService } from "./service";
export { type WebhookWorkerHandle } from "./worker";

export interface WebhooksModuleConfig {
  readonly retryBaseDelayMs?: number;
  readonly urlValidation?: WebhookUrlValidationOptions;
  readonly fetchImpl?: typeof fetch;
}

export interface WebhooksModule {
  readonly queue: WebhookDeliveriesQueueHandle;
  readonly service: WebhooksService;
  readonly dispatch: WebhookDispatcher["dispatch"];
  startWorker: (options?: { concurrency?: number }) => WebhookWorkerHandle;
  close: () => Promise<void>;
}

export function createWebhooksModule(deps: {
  readonly db: Database;
  readonly redis: Redis;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly queueRegistry: QueueRegistry;
  readonly config?: WebhooksModuleConfig;
}): WebhooksModule {
  const retryBaseDelayMs = deps.config?.retryBaseDelayMs ?? 5_000;
  const queue = createWebhookDeliveriesQueueHandle(deps.redis, {
    queueRegistry: deps.queueRegistry,
    retryBaseDelayMs,
  });
  const service = createWebhooksService({
    db: deps.db,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    queue,
    retryBaseDelayMs,
    urlValidation: deps.config?.urlValidation,
  });
  const workerPool = createManagedWorkerPool<WebhookDeliveryQueuePayload>();

  return {
    queue,
    service,
    dispatch: (eventType, data) => service.dispatch(eventType, data),
    startWorker(options) {
      queue.getQueue();
      return workerPool.track(
        createWebhookDeliveriesWorker({
          db: deps.db,
          redis: deps.redis,
          fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
          queueName: queue.queueName,
          prefix: queue.prefix,
          concurrency: options?.concurrency,
          retryBaseDelayMs,
          urlValidation: deps.config?.urlValidation,
          fetchImpl: deps.config?.fetchImpl,
        }),
      );
    },
    async close() {
      await workerPool.drainAll();
      await queue.close().catch(() => undefined);
    },
  };
}
