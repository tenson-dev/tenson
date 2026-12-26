import type { Database } from "@tenson/db";
import { UnrecoverableError, Worker } from "bullmq";
import type { Redis } from "ioredis";

import {
  deliverPasswordReset,
  type PasswordResetDelivery,
} from "../../modules/sessions/reset-mail";
import type { SettingsReader } from "../../modules/settings/reader";
import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  createManagedWorkerPool,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "./bullmq";
import type { MailMessage, MailNotificationAdapter, MailSendResult } from "./mail";
import { logger } from "./observability";

type MailDelivery =
  | { kind: "password-reset"; request: PasswordResetDelivery }
  | { kind: "job-alert"; message: Omit<MailMessage, "to">; logId: number };

const attempts = 5;

export function createMailQueue(deps: {
  redis: Redis;
  db: Database;
  settings: SettingsReader;
  queueRegistry: QueueRegistry;
  authSecret?: string;
  appUrl?: string;
}) {
  const { redis, db, settings, queueRegistry, authSecret, appUrl } = deps;
  const deliveries = createManagedQueueHandle<MailDelivery>(redis, QUEUE_NAMES.MAIL, {
    queueRegistry,
    defaultJobOptions: { attempts, backoff: { type: "exponential", delay: 1000 } },
  });
  const workers = createManagedWorkerPool<MailDelivery>();

  return {
    async addPasswordReset(request: PasswordResetDelivery) {
      await deliveries
        .getQueue()
        .add("password-reset", { kind: "password-reset", request }, { jobId: request.id });
    },
    async addAlert(message: Omit<MailMessage, "to">, logId: number) {
      await deliveries
        .getQueue()
        .add("job-alert", { kind: "job-alert", message, logId }, { jobId: `job-alert-${logId}` });
    },
    startWorker(mail: MailNotificationAdapter, recipients: readonly string[]) {
      deliveries.getQueue();
      const worker = new Worker<MailDelivery>(
        QUEUE_NAMES.MAIL,
        async (job) => {
          const { data } = job;
          let result: MailSendResult | undefined;
          if (data.kind === "password-reset") {
            if (!authSecret || !appUrl) {
              throw new UnrecoverableError(
                "Password reset delivery requires AUTH_SECRET and APP_URL",
              );
            }
            result = await deliverPasswordReset(
              { db, secret: authSecret, appUrl, settings, mail },
              data.request,
            );
          } else {
            result = await mail.sendMail({ ...data.message, to: recipients });
          }
          if (!result) return { status: "expired-or-superseded" };
          if (!result.delivered) {
            if (result.degraded)
              throw new UnrecoverableError("Mail transport is unavailable or has no recipients");
            throw new Error(`Mail transport ${result.provider} did not accept the message`);
          }
          logger.info(
            {
              deliveryId: job.id,
              kind: data.kind,
              provider: result.provider,
              messageId: result.messageId,
            },
            "Mail delivered",
          );
          return { status: "delivered", provider: result.provider };
        },
        {
          connection: createBullMQConnectionOptions(redis),
          prefix: deliveries.prefix,
          concurrency: 2,
        },
      );

      worker.on("failed", (job, error) => {
        if (!job) return;
        const terminal = job.attemptsMade >= attempts || error.name === "UnrecoverableError";
        const fields = {
          deliveryId: job.id,
          kind: job.data.kind,
          attempts: job.attemptsMade,
          err: error,
        };
        if (terminal) logger.error(fields, "Mail delivery dead letter");
        else logger.warn(fields, "Mail delivery will retry");
      });

      return workers.track(
        wrapManagedWorker(worker, { logTag: "mail", queueName: QUEUE_NAMES.MAIL }),
      );
    },
    async close() {
      await workers.drainAll();
      await deliveries.close();
    },
  };
}
