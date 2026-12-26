import type { Database, FieldCryptoKeyRing } from "@tenson/db";
import type { Redis } from "ioredis";

import { createManagedWorkerPool, type QueueRegistry } from "../../lib/infra/bullmq";
import type { DomainEventRegistry } from "../domain-events";
import type { RealtimeEventHub } from "../events/hub";
import type { SettingsReader } from "../settings/reader";
import {
  createWebhookDeliveriesQueueHandle,
  type WebhookDeliveriesQueueHandle,
  type WebhookDeliveryQueuePayload,
} from "./queue";
import { createWebhooksService, type WebhooksService } from "./service";
import type { WebhookUrlValidationOptions } from "./ssrf";
import { createWebhookDeliveriesWorker, type WebhookWorkerHandle } from "./worker";

export { createWebhooksRoute, webhooksRouteContracts } from "./route";
export { signWebhookPayload, verifyWebhookSignature } from "./signing";
export {
  assertSafeWebhookUrl,
  isBlockedIpAddress,
  resolveSafeWebhookTarget,
  type ValidatedWebhookTarget,
  type WebhookUrlValidationOptions,
} from "./ssrf";
export { type WebhooksService } from "./service";
export { type WebhookWorkerHandle } from "./worker";

export interface WebhooksModuleConfig {
  readonly retryBaseDelayMs?: number;
  readonly pendingSweepIntervalMs?: number;
  readonly pendingStaleMs?: number;
  readonly urlValidation?: WebhookUrlValidationOptions;
  readonly fetchImpl?: typeof fetch;
}

export interface WebhooksModule {
  readonly queue: WebhookDeliveriesQueueHandle;
  readonly service: WebhooksService;
  startWorker: (options?: { concurrency?: number }) => WebhookWorkerHandle;
  close: () => Promise<void>;
}

export function createWebhooksModule(deps: {
  readonly db: Database;
  readonly registry: DomainEventRegistry;
  readonly settings: SettingsReader;
  readonly eventHub: RealtimeEventHub;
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
    settings: deps.settings,
    registry: deps.registry,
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
    startWorker(options) {
      queue.getQueue();
      const rawHandle = createWebhookDeliveriesWorker({
        settings: deps.settings,
        eventHub: deps.eventHub,
        db: deps.db,
        redis: deps.redis,
        fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
        queue,
        queueName: queue.queueName,
        prefix: queue.prefix,
        concurrency: options?.concurrency,
        retryBaseDelayMs,
        pendingSweepIntervalMs: deps.config?.pendingSweepIntervalMs,
        pendingStaleMs: deps.config?.pendingStaleMs,
        urlValidation: deps.config?.urlValidation,
        fetchImpl: deps.config?.fetchImpl,
      });
      const tracked = workerPool.track(rawHandle);
      return {
        ...tracked,
        recoverPendingDeliveries: rawHandle.recoverPendingDeliveries,
      };
    },
    async close() {
      await workerPool.drainAll();
      await queue.close().catch(() => undefined);
    },
  };
}
