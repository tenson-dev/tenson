import { recoverExpiredRuns } from "@tenson/agent/server";
import type { Database, FieldCryptoKeyRing } from "@tenson/db";
import type { PermissionCode } from "@tenson/shared";
import type { Redis } from "ioredis";

import type { MailAlertEnv } from "../../env";
import {
  approvalOutcomeNotification,
  approvalOutcomeTopic,
  pendingApprovalNotification,
  pendingApprovalTopic,
} from "../../modules/agent/approvals/notification";
import { createApprovalQueue } from "../../modules/agent/approvals/worker";
import { purgeDerivatives } from "../../modules/agent/attachments/derivative-cleanup";
import { agentStoragePrefixes } from "../../modules/agent/attachments/prefixes";
import { startAttachmentProbeWorker } from "../../modules/agent/attachments/probe-worker";
import { cleanupProviderFiles } from "../../modules/agent/attachments/provider/cleanup";
import { createTranscription } from "../../modules/agent/attachments/transcription/service";
import { purgeTranscripts } from "../../modules/agent/attachments/transcription/store";
import {
  automationAlerts,
  automationCompletedNotification,
  automationTopic,
} from "../../modules/agent/automations/notification";
import { createAutomationQueue } from "../../modules/agent/automations/queue";
import type { AgentConfig } from "../../modules/agent/chat/runtime";
import { createEvaluations } from "../../modules/agent/evaluations/queue";
import { createDatasetWorker } from "../../modules/agent/evaluations/worker";
import type { KnowledgeFts } from "../../modules/agent/knowledge/indexing/fts";
import {
  createKnowledgeIndex,
  type KnowledgeRuntimeConfig,
} from "../../modules/agent/knowledge/indexing/worker";
import { modelAccess, type ModelAccess } from "../../modules/agent/models/connection";
import { createAgentAudit } from "../../modules/agent/observability/audit";
import { type AuthzService, createAuthzService } from "../../modules/authz/service";
import { type ConfigValues, createConfigValues } from "../../modules/configs/values";
import { createDomainEventBus, type DomainEventDefinition } from "../../modules/domain-events";
import { coreDomainEvents, jobFailed } from "../../modules/domain-events/core";
import { createRealtimeEventHub, type RealtimeEventHub } from "../../modules/events/hub";
import {
  createExportsModule,
  type ExportJobsWorkerHandle,
  type ExportsModule,
} from "../../modules/exports";
import { exportNotifications, exportTopic } from "../../modules/exports/notification";
import {
  createImportsModule,
  type ImportJobsWorkerHandle,
  type ImportsModule,
} from "../../modules/imports";
import { createJobsModule, type JobsModule } from "../../modules/jobs";
import { jobFailureNotification, jobFailureTopic } from "../../modules/jobs/alerts";
import type { JobHandlerRegistry } from "../../modules/jobs/registry";
import type { ScheduledJobsWorkerHandle } from "../../modules/jobs/worker";
import { createMetering } from "../../modules/metering/ingest";
import { createStorageInspections } from "../../modules/monitor/diagnostics/inspections";
import {
  createNotificationHub,
  defineNotificationTopic,
  type NotificationOptions,
} from "../../modules/notifications";
import { createLoginLockout } from "../../modules/sessions/login-lockout";
import { createSessionGovernanceService } from "../../modules/sessions/service";
import { createSettingsReader, type SettingsReader } from "../../modules/settings/reader";
import {
  createFileStorageService,
  createUnconfiguredObjectStorageClient,
  type FileScanner,
  type FileStorageService,
  startFileScanWorker,
  type ObjectStorageClient,
} from "../../modules/storage";
import type { StoragePrefix } from "../../modules/storage/governance/prefix-registry";
import {
  createWebhooksModule,
  type WebhooksModule,
  type WebhooksModuleConfig,
  type WebhookWorkerHandle,
} from "../../modules/webhooks";
import { webhookHealthNotification, webhookHealthTopic } from "../../modules/webhooks/notification";
import { startReconciliation } from "../async-utils";
import { createQueueRegistry } from "../infra/bullmq";
import {
  createMailNotificationAdapterFromEnv,
  parseEmailRecipients,
  type MailNotificationAdapter,
} from "../infra/mail";
import { createMailQueue } from "../infra/mail-queue";
import { logger } from "../infra/observability";
import { REDIS_KEY_PREFIXES } from "../redis/namespaces";
import { reconcileAndStartWorker } from "./bootstrap";
import { type ExcelModules, productionExcel } from "./excel-modules";
import { storageExtensions } from "./storage";

export interface StartBackgroundWorkersOptions {
  readonly logPrefix?: string;
  /**
   * Whether to start the async Export Jobs BullMQ consumer.
   * Defaults to `fileStorage.isConfigured` because Export Jobs require S3.
   */
  readonly enableExports?: boolean;
  readonly exportConcurrency?: number;
  /**
   * Whether to start the async Import Jobs BullMQ consumer.
   * Defaults to `fileStorage.isConfigured` because async Import Jobs read source workbooks from S3.
   */
  readonly enableImports?: boolean;
  readonly importConcurrency?: number;
  readonly enableWebhooks?: boolean;
  readonly webhookConcurrency?: number;
  /**
   * Whether to start the Agent evaluation BullMQ consumer.
   * Standalone Workers pass `false` because only API processes hold external observability observers.
   */
  readonly enableEvaluations?: boolean;
}

export interface StartedBackgroundWorkers {
  readonly scheduledJobsWorker: ScheduledJobsWorkerHandle;
  readonly exportJobsWorker: ExportJobsWorkerHandle | null;
  readonly importJobsWorker: ImportJobsWorkerHandle | null;
  readonly webhooksWorker: WebhookWorkerHandle | null;
}

export interface BackgroundRuntime {
  readonly modelAccess: ModelAccess;
  readonly knowledgeFts?: KnowledgeFts;
  readonly knowledgeIndex?: ReturnType<typeof createKnowledgeIndex>;
  readonly transcription?: ReturnType<typeof createTranscription>;
  readonly authzService: AuthzService;
  readonly objectStorage: ObjectStorageClient;
  readonly storageInspections: ReturnType<typeof createStorageInspections>;
  readonly fileStorage: FileStorageService;
  readonly configValues: ConfigValues;
  readonly settings: SettingsReader;
  readonly eventHub: RealtimeEventHub;
  readonly agentAutomations?: ReturnType<typeof createAutomationQueue>;
  readonly jobsModule: JobsModule;
  readonly exportsModule: ExportsModule;
  readonly importsModule: ImportsModule;
  readonly domainEventBus: ReturnType<typeof createDomainEventBus<typeof coreDomainEvents>>;
  readonly notifications: ReturnType<typeof createNotificationHub>;
  readonly webhooksModule: WebhooksModule;
  readonly mailConfigured: boolean;
  readonly mailQueue: ReturnType<typeof createMailQueue>;
  readonly metering: ReturnType<typeof createMetering>;
  readonly datasetRuns?: ReturnType<typeof createDatasetWorker>;
  readonly evaluations: ReturnType<typeof createEvaluations>;
  readonly sessionGovernance?: ReturnType<typeof createSessionGovernanceService>;
  readonly approvals?: ReturnType<typeof createApprovalQueue>;
  readonly agentAudit: ReturnType<typeof createAgentAudit>;
  readonly enableDemoModules: boolean;
  startWorkers: (
    env: MailAlertEnv,
    options?: StartBackgroundWorkersOptions,
  ) => Promise<StartedBackgroundWorkers>;
  /**
   * Drain Agent Automations and approvals first. Running tools can still enqueue
   * exports, approval notifications and webhook deliveries until these Workers stop.
   * 1. `exportsModule.close()` — drains in-flight Export Jobs while Redis Pub/Sub is STILL open so
   *    final `export.completed` SSE notifications reach connected replicas
   * 2. Drain imports, webhooks, image and provider cleanup, File probes and scans, then Agent audit and evaluation workers.
   * 3. Drain Scheduled Jobs before metering and mail so cleanup can credit storage and
   *    failures can enqueue alerts. Close shared queues only after all producers drain.
   * 4. `eventHub.close()` — terminates remaining SSE streams and quits Redis Pub/Sub
   * 5. `objectStorage.close()` — destroys S3 HTTP agent sockets
   */
  close: () => Promise<void>;
}

export interface CreateBackgroundRuntimeDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly objectStorage?: ObjectStorageClient;
  readonly storagePrefixes?: readonly StoragePrefix[];
  readonly fileScanner?: FileScanner;
  readonly knowledge?: KnowledgeRuntimeConfig;
  readonly jobHandlerRegistry?: JobHandlerRegistry;
  readonly syncExportMaxRows?: number;
  readonly asyncImportThresholdBytes?: number;
  readonly sseLimits?: {
    readonly maxConnectionsPerUser?: number;
    readonly maxGlobalConnections?: number;
    readonly replayMaxEventsPerChannel?: number;
    readonly replayTtlMs?: number;
    readonly sessionCheckIntervalMs?: number;
  };
  readonly excel?: ExcelModules;
  readonly trustedOrigins?: readonly string[];
  readonly authSecret?: string;
  readonly appUrl?: string;
  readonly mail?: MailNotificationAdapter;
  readonly permissionCodes?: readonly PermissionCode[];
  readonly enableDemoModules?: boolean;
  readonly domainEvents?: readonly DomainEventDefinition[];
  readonly notifications?: NotificationOptions;
  readonly enableOutboundNotifications?: boolean;
  readonly webhooks?: WebhooksModuleConfig;
  readonly ollamaBaseUrl?: string;
  readonly modelAllowedHosts?: readonly string[];
  readonly agent?: AgentConfig;
}

/**
 * Single composition root for background infrastructure shared by `apps/api` (`index.ts`),
 * standalone Worker (`worker.ts`), and integration test harness (`harness.ts`).
 */
export function createBackgroundRuntime(deps: CreateBackgroundRuntimeDeps): BackgroundRuntime {
  const access = modelAccess(deps.fieldCryptoKeyRing, deps.modelAllowedHosts, deps.ollamaBaseUrl);
  const authzService = createAuthzService(deps.db, deps.redis, deps.permissionCodes);
  const objectStorage = deps.objectStorage ?? createUnconfiguredObjectStorageClient();
  const configValues = createConfigValues(deps.db, deps.redis);
  const settings = createSettingsReader(configValues);
  const enableDemoModules = Boolean(deps.enableDemoModules);
  const queueRegistry = createQueueRegistry();
  const storageInspections = createStorageInspections({
    db: deps.db,
    redis: deps.redis,
    storage: objectStorage,
    queueRegistry,
    settings,
    prefixes: [...agentStoragePrefixes(deps.db), ...(deps.storagePrefixes ?? [])],
  });
  const agentAudit = createAgentAudit(deps.db, deps.redis, queueRegistry);
  const metering = createMetering(deps.db, deps.redis, queueRegistry);
  const datasetRuns = deps.agent
    ? createDatasetWorker({
        db: deps.db,
        redis: deps.redis,
        queueRegistry,
        metering,
        authzService,
        models: deps.agent,
        settings,
      })
    : undefined;
  const evaluations = createEvaluations(
    deps.db,
    deps.redis,
    queueRegistry,
    metering,
    deps.agent,
    settings,
  );
  const fileStorage = createFileStorageService({
    extensions: storageExtensions,
    db: deps.db,
    storage: objectStorage,
    settings,
    scanUploads: !!deps.fileScanner,
    enableDemoModules,
  });
  let stopProviderCleanup: (() => Promise<void>) | undefined;
  const knowledgeIndex = fileStorage.isConfigured
    ? createKnowledgeIndex({
        knowledge: deps.knowledge,
        db: deps.db,
        redis: deps.redis,
        queueRegistry,
        access,
        storage: objectStorage,
        metering,
        settings,
      })
    : undefined;
  const transcription = fileStorage.isConfigured
    ? createTranscription({
        db: deps.db,
        redis: deps.redis,
        fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
        modelAccess: access,
        objectStorage,
        settings,
        authzService,
        enableDemoModules,
        queueRegistry,
        metering,
      })
    : undefined;
  let stopTranscriptCleanup: (() => Promise<void>) | undefined;
  let stopImageCleanup: (() => Promise<void>) | undefined;
  let recoveryTimer: NodeJS.Timeout | undefined;
  let recovering: Promise<void> | undefined;
  function sweepExpiredRuns() {
    recovering ??= recoverExpiredRuns({
      db: deps.db,
      redis: deps.redis,
      prefix: REDIS_KEY_PREFIXES.agent,
    })
      .catch((err) =>
        logger.error({ scope: "agent:runs", err }, "Could not recover expired Agent Runs"),
      )
      .finally(() => {
        recovering = undefined;
      });
  }
  let probeWorker: ReturnType<typeof startAttachmentProbeWorker> | undefined;
  let scanWorker: ReturnType<typeof startFileScanWorker> | undefined;
  const eventHub = createRealtimeEventHub({
    redis: deps.redis,
    ...deps.sseLimits,
  });
  const mailQueue = createMailQueue({ ...deps, queueRegistry, settings });
  const sessionGovernance =
    deps.authSecret && deps.appUrl
      ? createSessionGovernanceService({
          db: deps.db,
          authSecret: deps.authSecret,
          appUrl: deps.appUrl,
          trustedOrigins: deps.trustedOrigins,
          fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
          enqueuePasswordReset: (request) => mailQueue.addPasswordReset(request),
          eventHub,
          settings,
          loginLockout: createLoginLockout(deps.redis, deps.authSecret),
        })
      : undefined;
  const excel = deps.excel ?? productionExcel;

  let mailer = deps.mail;
  let jobAlertEmails: readonly string[] = [];
  const domainEventBus = createDomainEventBus(coreDomainEvents);
  for (const definition of deps.domainEvents ?? []) domainEventBus.registry.register(definition);
  const exportsModule = createExportsModule({
    domainEventBus,
    onAgentExportJob: evaluations.exportJobOutcome,
    db: deps.db,
    redis: deps.redis,
    fileStorage,
    eventHub,
    registry: excel.createExportRegistry(deps),
    permissionCodes: deps.permissionCodes,
    settings,
    queueRegistry,
    syncExportMaxRows: deps.syncExportMaxRows,
  });

  const importsModule = createImportsModule({
    db: deps.db,
    redis: deps.redis,
    authzService,
    objectStorage,
    fileStorage,
    settings,
    eventHub,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    definitions: excel.importDefinitions,
    queueRegistry,
    asyncImportThresholdBytes: deps.asyncImportThresholdBytes,
  });

  const notificationKeyRing =
    deps.enableOutboundNotifications === false ? undefined : deps.fieldCryptoKeyRing;
  const notifications = createNotificationHub({
    db: deps.db,
    redis: deps.redis,
    fieldCryptoKeyRing: notificationKeyRing,
    settings,
    queueRegistry,
    events: domainEventBus.registry,
    eventHub,
    appUrl: deps.appUrl,
    mailer: () => mailer,
    options: {
      ...deps.notifications,
      topics: [
        webhookHealthTopic,
        defineNotificationTopic({
          key: "security.critical",
          group: "security",
          labelKey: "securityCritical.title",
          descriptionKey: "securityCritical.description",
          defaultChannels: ["in_app", "email"],
          mandatory: true,
        }),
        jobFailureTopic,
        exportTopic,
        automationTopic,
        pendingApprovalTopic,
        approvalOutcomeTopic,
        ...(deps.notifications?.topics ?? []),
      ],
      definitions: [
        webhookHealthNotification(deps.db),
        jobFailureNotification(deps.db, () => jobAlertEmails),
        ...exportNotifications,
        automationCompletedNotification,
        ...automationAlerts,
        pendingApprovalNotification(deps.db),
        approvalOutcomeNotification,
        ...(deps.notifications?.definitions ?? []),
      ],
    },
  });
  domainEventBus.subscribe("notifications", notifications.dispatch);
  const jobsModule = createJobsModule({
    db: deps.db,
    redis: deps.redis,
    objectStorage,
    fileStorage,
    settings,
    notifications,
    queueRegistry,
    jobHandlerRegistry: deps.jobHandlerRegistry,
  });

  const webhooksModule = createWebhooksModule({
    settings,
    domainEventBus,
    db: deps.db,
    redis: deps.redis,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    queueRegistry,
    config: deps.webhooks,
  });
  domainEventBus.subscribe("webhooks", async (event, data) => {
    if (event.webhookSubscribable !== false)
      await webhooksModule.service.dispatch(event.type, data);
  });

  let closePromise: Promise<void> | null = null;

  const services = () => ({
    ...runtime,
    db: deps.db,
    redis: deps.redis,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
  });
  const approvals =
    deps.agent && createApprovalQueue(deps.redis, queueRegistry, deps.agent, services);
  const agentAutomations =
    deps.agent && createAutomationQueue(deps.db, deps.redis, queueRegistry, deps.agent, services);
  const runtime: BackgroundRuntime = {
    agentAutomations,
    approvals,
    sessionGovernance,
    modelAccess: access,
    knowledgeFts: deps.knowledge?.fts,
    knowledgeIndex,
    transcription,
    authzService,
    objectStorage,
    fileStorage,
    storageInspections,
    configValues,
    settings,
    eventHub,
    jobsModule,
    exportsModule,
    importsModule,
    domainEventBus,
    notifications,
    webhooksModule,
    agentAudit,
    datasetRuns,
    evaluations,
    metering,
    get mailConfigured() {
      return mailer?.degraded === false;
    },
    mailQueue,
    enableDemoModules,
    async startWorkers(
      env: MailAlertEnv,
      options?: StartBackgroundWorkersOptions,
    ): Promise<StartedBackgroundWorkers> {
      const logPrefix = options?.logPrefix ?? "[worker]";
      mailer = deps.mail ?? createMailNotificationAdapterFromEnv(env);
      jobAlertEmails = parseEmailRecipients(env.JOB_ALERT_EMAIL_TO);
      await mailQueue.startWorker(mailer).waitUntilReady();
      if (notificationKeyRing) await notifications.startWorker().waitUntilReady();
      await metering.startWorker().waitUntilReady();
      await approvals?.startWorker().waitUntilReady();
      await agentAudit.startWorker().waitUntilReady();
      if (options?.enableEvaluations !== false) {
        await evaluations.startWorker()?.waitUntilReady();
      }
      await datasetRuns?.startWorker().waitUntilReady();
      await agentAutomations?.start();
      const scheduledJobsWorker = await reconcileAndStartWorker(
        jobsModule,
        (event) => domainEventBus.publish(jobFailed.type, event),
        { logPrefix },
      );

      if (deps.fileScanner) {
        scanWorker ??= startFileScanWorker({
          db: deps.db,
          redis: deps.redis,
          queueRegistry,
          storage: objectStorage,
          scanner: deps.fileScanner,
          onRelease: fileStorage.onRelease,
        });
        await scanWorker.waitUntilReady();
      }
      // Removal outlives both chat availability and the local storage bucket.
      stopProviderCleanup ??= startReconciliation(
        5_000,
        (signal) => cleanupProviderFiles(deps.db, access, signal),
        () => logger.error({ scope: "agent:provider-cleanup" }, "Could not reconcile remote files"),
      );
      if (fileStorage.isConfigured) {
        await storageInspections.startWorker().waitUntilReady();
        stopImageCleanup ??= startReconciliation(
          60_000,
          (signal) => purgeDerivatives(deps.db, objectStorage, new Date(), signal),
          () =>
            logger.error({ scope: "storage:derivatives" }, "Could not reconcile retired images"),
        );
      }
      // Encrypted segments must expire even after object storage is disconnected.
      stopTranscriptCleanup ??= startReconciliation(
        60_000,
        () => purgeTranscripts(deps.db),
        () =>
          logger.error(
            { scope: "agent:transcription" },
            "Could not remove expired transcript segments",
          ),
      );
      if (fileStorage.isConfigured) {
        await knowledgeIndex?.startWorker().waitUntilReady();
        await transcription?.startWorker().waitUntilReady();
        probeWorker ??= startAttachmentProbeWorker({
          db: deps.db,
          redis: deps.redis,
          queueRegistry,
          storage: objectStorage,
          authzService,
          settings,
          enableDemoModules,
        });
        await probeWorker.waitUntilReady();
      }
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
        logger.info({ scope: logPrefix }, `${logPrefix} Export Jobs Worker disabled`);
      }

      const shouldStartImports = options?.enableImports ?? fileStorage.isConfigured;
      let importJobsWorker: ImportJobsWorkerHandle | null = null;
      if (shouldStartImports) {
        importJobsWorker = importsModule.startWorker({
          concurrency: options?.importConcurrency,
        });
        await importJobsWorker.waitUntilReady();
        logger.info(
          { scope: logPrefix },
          `${logPrefix} Import Jobs Worker ready and listening for import-jobs`,
        );
      } else {
        logger.info({ scope: logPrefix }, `${logPrefix} Import Jobs Worker disabled`);
      }

      const shouldStartWebhooks = options?.enableWebhooks ?? true;
      let webhooksWorker: WebhookWorkerHandle | null = null;
      if (shouldStartWebhooks) {
        webhooksWorker = webhooksModule.startWorker({
          concurrency: options?.webhookConcurrency,
        });
        await webhooksWorker.waitUntilReady();
        logger.info(
          { scope: logPrefix },
          `${logPrefix} Webhook Deliveries Worker ready and listening for webhook-deliveries`,
        );
      }

      // Recover runs left behind by a previous process before starting the periodic sweep.
      if (!recoveryTimer) {
        sweepExpiredRuns();
        recoveryTimer = setInterval(sweepExpiredRuns, 60_000).unref();
      }
      return { scheduledJobsWorker, exportJobsWorker, importJobsWorker, webhooksWorker };
    },
    close(): Promise<void> {
      if (!closePromise) {
        closePromise = (async () => {
          clearInterval(recoveryTimer);
          const imageCleanup = stopImageCleanup?.();
          const providerCleanup = stopProviderCleanup?.();
          if (recovering) await recovering;
          if (agentAutomations)
            await agentAutomations
              .close()
              .catch((err) =>
                logger.error(
                  { scope: "agent:automations", err },
                  "Could not drain automation Worker",
                ),
              );
          if (approvals)
            await approvals
              .close()
              .catch((err) =>
                logger.error({ scope: "agent:approvals", err }, "Could not drain approval Worker"),
              );
          await exportsModule.close().catch((error) => {
            logger.error(
              { scope: "[runtime]", err: error },
              "[runtime] error closing ExportsModule",
            );
          });
          await importsModule.close().catch((error) => {
            logger.error(
              { scope: "[runtime]", err: error },
              "[runtime] error closing ImportsModule",
            );
          });
          await webhooksModule.close().catch((error) => {
            logger.error(
              { scope: "[runtime]", err: error },
              "[runtime] error closing WebhooksModule",
            );
          });
          await Promise.all([imageCleanup, providerCleanup]);
          await stopTranscriptCleanup?.();
          await knowledgeIndex
            ?.close()
            .catch(() =>
              logger.error({ scope: "agent:knowledge" }, "Could not close Knowledge Base Worker"),
            );
          await transcription?.close().catch(() => {
            logger.error(
              { scope: "agent:transcription" },
              "Could not close attachment transcription Worker",
            );
          });
          await probeWorker?.close().catch(() => {
            logger.error({ scope: "agent:probe" }, "Could not close attachment inspection Worker");
          });
          await storageInspections.close().catch((err) => {
            logger.error(
              { scope: "storage:inspect", err },
              "Could not close storage inspection Worker",
            );
          });
          await scanWorker?.close().catch((err) => {
            logger.error({ scope: "storage:scan", err }, "Could not close File scan Worker");
          });
          await agentAudit.close().catch((err) => {
            logger.error({ scope: "agent:audit", err }, "Could not drain agent audit records");
          });
          await datasetRuns?.close().catch((err) => {
            logger.error({ scope: "agent:evaluation", err }, "Could not drain regression runs");
          });
          await evaluations.close().catch((err) => {
            logger.error({ scope: "agent:evaluation", err }, "Could not drain evaluations");
          });
          await jobsModule.close().catch((error) => {
            logger.error({ scope: "[runtime]", err: error }, "[runtime] error closing JobsModule");
          });
          await metering.close().catch((err) => {
            logger.error({ scope: "metering", err }, "Could not drain usage ingestion");
          });
          await notifications.close().catch((err) => {
            logger.error(
              { scope: "notifications", err },
              "Could not close notification deliveries",
            );
          });
          await mailQueue.close().catch((error) => {
            logger.error({ scope: "[runtime]", err: error }, "[runtime] error closing mail queue");
          });
          await queueRegistry.closeAll();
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
  return runtime;
}
