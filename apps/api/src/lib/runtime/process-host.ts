import { serve } from "@hono/node-server";
import { getPermissionCodes } from "@tenson/shared";

import { createAppWithRuntime } from "../../app";
import {
  loadAndParseApiEnv,
  loadAndParseWorkerEnv,
  parseApiEnv,
  parseWorkerEnv,
  resolveFieldCryptoKeyRing,
  type WorkerEnv,
} from "../../env";
import type { ApiRateLimitConfig } from "../../middlewares/rate-limit";
import { checkKnowledgeFts } from "../../modules/agent/knowledge/indexing/fts";
import type { KnowledgeRuntimeConfig } from "../../modules/agent/knowledge/indexing/worker";
import { createDocumentParser } from "../../modules/agent/knowledge/parsers/http";
import { createAgentModelSource, type AgentAdapters } from "../../modules/agent/models/runtime";
import type { JobHandlerRegistry } from "../../modules/jobs/registry";
import { startServerNodeHeartbeat } from "../../modules/monitor/server/service";
import { createOidcProvider } from "../../modules/sso/providers";
import { createClamAvScanner, createS3ObjectStorageClient } from "../../modules/storage";
import { createMailNotificationAdapterFromEnv } from "../infra/mail";
import {
  agentObservers,
  configureLogger,
  logger,
  shutdownObservability,
} from "../infra/observability";
import { createBackgroundRuntime } from "./background-runtime";
import {
  type CloseableHttpServer,
  createBackingStores,
  installGracefulShutdown,
  installProcessCrashHandlers,
  warnOnProductionHttp,
} from "./bootstrap";

function modelAccessConfig(env: Pick<WorkerEnv, "OLLAMA_BASE_URL" | "AI_MODEL_ALLOWED_HOSTS">) {
  return { ollamaBaseUrl: env.OLLAMA_BASE_URL, modelAllowedHosts: env.AI_MODEL_ALLOWED_HOSTS };
}

async function knowledgeConfig(
  env: WorkerEnv,
  stores: ReturnType<typeof createBackingStores>,
): Promise<KnowledgeRuntimeConfig> {
  try {
    const fts = env.KNOWLEDGE_FTS;
    await checkKnowledgeFts(stores.db, fts);
    return {
      fts,
      documentParser: createDocumentParser(env),
      documentParserMode: env.KNOWLEDGE_PARSER_MODE,
    };
  } catch (error) {
    await stores.close();
    throw error;
  }
}

export interface StartApiProcessOptions {
  readonly rawEnv?: NodeJS.ProcessEnv;
  readonly rateLimit?: ApiRateLimitConfig;
  readonly agentAdapter?: AgentAdapters;
  readonly jobHandlerRegistry?: JobHandlerRegistry;
  readonly enableEmbeddedWorkers?: boolean;
  readonly enableExports?: boolean;
  readonly logPrefix?: string;
  readonly onReady?: (info: { port: number; url: string }) => void;
  readonly signalTarget?: Pick<NodeJS.Process, "on" | "off">;
  readonly exit?: (code: number) => void;
}

export interface RunningApiProcess {
  readonly server: CloseableHttpServer;
  readonly shutdown: () => Promise<void>;
  readonly uninstall: () => void;
}

export interface StartWorkerProcessOptions {
  readonly rawEnv?: NodeJS.ProcessEnv;
  readonly logPrefix?: string;
  readonly signalTarget?: Pick<NodeJS.Process, "on" | "off">;
  readonly exit?: (code: number) => void;
}

export interface RunningWorkerProcess {
  readonly shutdown: () => Promise<void>;
  readonly uninstall: () => void;
}

/**
 * Boots the full standalone Hono API process (env, structured logger, PostgreSQL/Redis stores,
 * native Session authentication, S3 object storage, BullMQ Export/Scheduled workers, HTTP listener) and wires the
 * canonical ordered graceful shutdown sequence (`503 draining` -> SSE drain + HTTP close ->
 * worker drain -> Pub/Sub & storage close -> observability flush -> DB/Redis close -> watchdog).
 */
export async function startApiProcess(
  options: StartApiProcessOptions = {},
): Promise<RunningApiProcess> {
  const logPrefix = options.logPrefix ?? "[api]";
  const env = options.rawEnv ? parseApiEnv(options.rawEnv) : loadAndParseApiEnv();
  configureLogger({
    level: env.LOG_LEVEL,
    serviceName: env.OTEL_SERVICE_NAME,
  });
  warnOnProductionHttp(env);

  const stores = createBackingStores({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    dbPool: env.dbPool,
    slowQueryThresholdMs: env.SLOW_SQL_THRESHOLD_MS,
  });

  const knowledge = await knowledgeConfig(env, stores);
  const objectStorage = createS3ObjectStorageClient(env.storage);

  const enableEmbeddedWorkers = options.enableEmbeddedWorkers ?? env.ENABLE_EMBEDDED_WORKERS;
  const { app, runtime, startObservability, markDraining, drainConnections, close } =
    createAppWithRuntime({
      pool: stores.pool,
      enableEmbeddedWorkers,
      environment: env.NODE_ENV,
      db: stores.db,
      redis: stores.redis,
      authSecret: env.AUTH_SECRET,
      identityProviders: env.OIDC_PROVIDERS.map((provider) => createOidcProvider(provider)),
      appUrl: env.APP_URL,
      production: env.NODE_ENV === "production",
      ...modelAccessConfig(env),
      knowledge,
      agent: {
        adapters: options.agentAdapter,
        observers: agentObservers(env),
        observerAllowedHosts: env.AI_OBSERVER_ALLOWED_HOSTS,
        sandboxAllowedHosts: env.AI_SANDBOX_ALLOWED_HOSTS,
        mcpAllowedHosts: env.AI_MCP_ALLOWED_HOSTS,
        skillAllowedHosts: env.AI_SKILL_ALLOWED_HOSTS,
      },
      openapiPublic: env.OPENAPI_PUBLIC,
      metrics: {
        token: env.METRICS_TOKEN,
        serviceName: env.OTEL_SERVICE_NAME,
        otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
        otlpHeaders: env.OTEL_EXPORTER_OTLP_HEADERS,
      },
      mail: createMailNotificationAdapterFromEnv(env),
      rateLimit: options.rateLimit,
      trustedOrigins: env.trustedOrigins,
      corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS,
      captcha: env.captcha.server,
      captchaPublicConfig: env.captcha.publicConfig,
      fieldCryptoKeyRing: env.fieldCryptoKeyRing,
      syncExportMaxRows: env.SYNC_EXPORT_MAX_ROWS,
      asyncImportThresholdBytes: env.ASYNC_IMPORT_THRESHOLD_BYTES,
      sseLimits: {
        maxConnectionsPerUser: env.SSE_MAX_CONNECTIONS_PER_USER,
        maxGlobalConnections: env.SSE_MAX_GLOBAL_CONNECTIONS,
      },
      objectStorage,
      fileScanner: createClamAvScanner(env),
      enableDemoModules: env.ENABLE_DEMO_MODULES,
      ...(options.jobHandlerRegistry ? { jobHandlerRegistry: options.jobHandlerRegistry } : {}),
      ...(env.trustedProxies ? { trustedProxies: env.trustedProxies } : {}),
    });

  // Load DB-managed AI observability configuration and subscribe to hot-reload broadcasts.
  await startObservability();
  // Start the evaluation consumer with the API observers even when embedded workers are disabled.
  await runtime.evaluations.startWorker()?.waitUntilReady();
  if (enableEmbeddedWorkers) {
    await runtime.startWorkers(env, {
      logPrefix: `${logPrefix}:jobs`,
      enableExports: options.enableExports ?? true,
    });
  } else {
    logger.info(
      { scope: logPrefix },
      `${logPrefix} Embedded BullMQ workers disabled (ENABLE_EMBEDDED_WORKERS=false); jobs will be consumed by standalone worker nodes`,
    );
  }

  const heartbeat = startServerNodeHeartbeat(stores.redis, "api");
  const server = serve(
    {
      fetch: app.fetch,
      hostname: env.API_HOST,
      port: env.API_PORT,
    },
    (info) => {
      const host = env.API_HOST === "0.0.0.0" ? "localhost" : env.API_HOST;
      const url = `http://${host}:${info.port}`;
      logger.info(
        { scope: logPrefix, host: env.API_HOST, port: info.port, url },
        `api listening on ${url}`,
      );
      options.onReady?.({ port: info.port, url });
    },
  );
  if ("headersTimeout" in server) {
    server.headersTimeout = env.HTTP_HEADERS_TIMEOUT_MS;
    server.keepAliveTimeout = env.HTTP_KEEP_ALIVE_TIMEOUT_MS;
    server.requestTimeout = env.HTTP_REQUEST_TIMEOUT_MS;
  }

  const lifecycle = installGracefulShutdown({
    markDraining: () => {
      markDraining();
      heartbeat.markDraining();
    },
    drainDelayMs: env.SHUTDOWN_DRAIN_DELAY_MS,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    server,
    // Notify & drain active SSE HTTP streams so `server.close()` completes without closing Redis Pub/Sub early;
    // in-flight Export Jobs can still publish final `export.completed` events before `close()` runs.
    drainConnections,
    closeRuntime: async () => {
      try {
        await close();
      } finally {
        await heartbeat.close();
      }
    },
    flushTelemetry: () => shutdownObservability(),
    closeStores: stores.close,
    logPrefix,
    signalTarget: options.signalTarget,
    exit: options.exit,
  });

  const crashHandlers = installProcessCrashHandlers({
    logPrefix,
    processTarget: options.signalTarget,
    onFatal: () => {
      void lifecycle.shutdown(1);
    },
  });

  return {
    server,
    shutdown: lifecycle.shutdown,
    uninstall() {
      crashHandlers.uninstall();
      lifecycle.uninstall();
    },
  };
}

/**
 * Boots the standalone BullMQ Worker process using the isolated Worker env profile and shares the
 * exact same ordered graceful shutdown and observability flush sequence as `startApiProcess`.
 */
export async function startWorkerProcess(
  options: StartWorkerProcessOptions = {},
): Promise<RunningWorkerProcess> {
  const logPrefix = options.logPrefix ?? "[worker]";
  const env = options.rawEnv ? parseWorkerEnv(options.rawEnv) : loadAndParseWorkerEnv();
  configureLogger({
    level: env.LOG_LEVEL,
    serviceName: env.OTEL_SERVICE_NAME,
  });

  const stores = createBackingStores({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    dbPool: env.dbPool,
    slowQueryThresholdMs: env.SLOW_SQL_THRESHOLD_MS,
  });

  const knowledge = await knowledgeConfig(env, stores);
  const objectStorage = env.storage ? createS3ObjectStorageClient(env.storage) : undefined;
  const fieldCryptoKeyRing = resolveFieldCryptoKeyRing(env.fieldCryptoKeyRing, {
    // Without S3, Export Jobs are disabled so the Worker never uses the development key ring.
    allowDevFallback: !env.storage,
  });

  const canDecryptSecrets = env.NODE_ENV !== "production" || Boolean(env.fieldCryptoKeyRing);
  if (!canDecryptSecrets) {
    logger.warn(
      { scope: logPrefix },
      `${logPrefix} Encrypted credential workers (notifications, webhooks, agent automations, dataset runs) disabled because FIELD_ENCRYPTION_KEY is not configured in production`,
    );
  }

  const background = createBackgroundRuntime({
    agent: canDecryptSecrets
      ? {
          ...createAgentModelSource(
            { db: stores.db, fieldCryptoKeyRing },
            env.AI_MODEL_ALLOWED_HOSTS,
            env.OLLAMA_BASE_URL,
            objectStorage?.publicEndpoint,
          ),
          mcpAllowedHosts: env.AI_MCP_ALLOWED_HOSTS,
          sandboxAllowedHosts: env.AI_SANDBOX_ALLOWED_HOSTS,
        }
      : undefined,
    ...modelAccessConfig(env),
    knowledge,
    db: stores.db,
    redis: stores.redis,
    fieldCryptoKeyRing,
    objectStorage,
    fileScanner: createClamAvScanner(env),
    authSecret: env.AUTH_SECRET,
    appUrl: env.APP_URL,
    enableDemoModules: env.ENABLE_DEMO_MODULES,
    permissionCodes: getPermissionCodes({ includeDemoModules: env.ENABLE_DEMO_MODULES }),
  });

  await background.startWorkers(env, {
    logPrefix,
    enableNotifications: canDecryptSecrets,
    enableWebhooks: canDecryptSecrets,
    enableEvaluations: false,
  });
  const heartbeat = startServerNodeHeartbeat(stores.redis, "worker");
  logger.info(
    { scope: logPrefix },
    `${logPrefix} Scheduled Jobs Worker ready and listening for jobs`,
  );

  const lifecycle = installGracefulShutdown({
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    markDraining: () => heartbeat.markDraining(),
    closeRuntime: async () => {
      try {
        await background.close();
      } finally {
        await heartbeat.close();
      }
    },
    flushTelemetry: () => shutdownObservability(),
    closeStores: stores.close,
    logPrefix,
    signalTarget: options.signalTarget,
    exit: options.exit,
  });

  const crashHandlers = installProcessCrashHandlers({
    logPrefix,
    processTarget: options.signalTarget,
    onFatal: () => {
      void lifecycle.shutdown(1);
    },
  });

  return {
    shutdown: lifecycle.shutdown,
    uninstall() {
      crashHandlers.uninstall();
      lifecycle.uninstall();
    },
  };
}
