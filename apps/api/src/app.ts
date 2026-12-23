import { httpInstrumentationMiddleware } from "@hono/otel";
import { Scalar } from "@scalar/hono-api-reference";
import { ChatRejected, type AgentMeter, type AgentModelOverride } from "@tenson/agent/server";
import { createDb, type Database, type DbPool, type FieldCryptoKeyRing } from "@tenson/db";
import {
  ERROR_CODES,
  getPermissionCodes,
  MAX_IMPORT_BODY_SIZE_BYTES,
  VOICE_DICTATION_MAX_REQUEST_BYTES,
} from "@tenson/shared";
import { bodyLimit } from "hono/body-limit";
import { except } from "hono/combine";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import type { Logger } from "pino";

import { mountOpenApiRoutes } from "./app-routes";
import { resolveFieldCryptoKeyRing } from "./env";
import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "./lib/client-ip";
import { resolveHttpError, jsonHttpError } from "./lib/errors";
import { productionExcel } from "./lib/excel-modules";
import { createRequestPreferencesMiddleware, getRequestPreferences } from "./lib/i18n";
import { createApiMetrics, type MetricsOptions } from "./lib/metrics";
import { captureApiException } from "./lib/observability";
import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG, tryGetRemoteAddress } from "./lib/openapi";
import { checkRedisHealth, createRedisMonitorClient } from "./lib/redis";
import { type ApiRuntime, type CreateApiRuntimeDeps, createApiRuntime } from "./lib/runtime";
import type { CaptchaConfig } from "./middlewares/captcha";
import { requestLoggerMiddleware } from "./middlewares/request-logger";
import { createApiCorsMiddleware } from "./middlewares/trusted-origin";
import { mountAgentChat, type AgentConfig } from "./modules/agent/chat";
import {
  createAgentModelSource,
  type AgentAdapters,
  type AgentModelSource,
} from "./modules/agent/models/runtime";
import { createObservabilityController } from "./modules/agent/observability/config";
import { maxSkillRequestBytes } from "./modules/agent/skills/bundle";
import type { PublicCaptchaConfig } from "./modules/auth-config/route";
import { createQueueBoardRoute, QUEUE_BOARD_BASE_PATH } from "./modules/jobs/board";

export interface AppDeps extends Omit<CreateApiRuntimeDeps, "db" | "fieldCryptoKeyRing" | "agent"> {
  pool: DbPool;
  db?: Database;
  captchaPublicConfig?: PublicCaptchaConfig;
  agent?: Omit<AgentConfig, keyof AgentModelSource> & {
    adapters?: AgentAdapters;
    skillAllowedHosts?: readonly string[];
    skillSourceFetch?: typeof fetch;
  };
  captcha?: CaptchaConfig | null;
  corsAllowedOrigins?: readonly string[];
  trustedProxies?: string[];
  fieldCryptoKeyRing?: FieldCryptoKeyRing;
  sseHeartbeatMs?: number;
  sseSessionCheckIntervalMs?: number;
  production?: boolean;
  openapiPublic?: boolean;
  metrics?: MetricsOptions;
  enableDemoModules?: boolean;
  logger?: Logger;
}

export interface ApiAppInstance {
  app: ReturnType<typeof createOpenAPIApp>;
  runtime: ApiRuntime;
  startObservability: () => Promise<void>;
  markDraining: () => void;
  drainConnections: () => Promise<void>;
  close: () => Promise<void>;
}

const BASE_SECURE_HEADERS = {
  xContentTypeOptions: "nosniff",
  xFrameOptions: "DENY",
  referrerPolicy: "strict-origin-when-cross-origin",
  strictTransportSecurity: "max-age=31536000",
  permissionsPolicy: { camera: false, microphone: false, geolocation: false },
  xXssProtection: "0",
} as const;

export function createAppWithRuntime(deps: AppDeps): ApiAppInstance {
  const app = createOpenAPIApp();
  let draining = false;
  let closePromise: Promise<void> | undefined;
  const db = deps.db ?? createDb(deps.pool);
  const fieldCryptoKeyRing = resolveFieldCryptoKeyRing(deps.fieldCryptoKeyRing);
  const trustedProxies = deps.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const excel = deps.excel ?? productionExcel;
  const adapters = deps.agent?.adapters;
  const staticObservers =
    typeof deps.agent?.observers === "function" ? deps.agent.observers() : deps.agent?.observers;
  const observabilityController = deps.agent
    ? createObservabilityController({
        db,
        redis: deps.redis,
        fieldCryptoKeyRing,
        envObservers: staticObservers,
      })
    : undefined;
  const agentConfig = deps.agent && {
    ...deps.agent,
    observers: observabilityController
      ? observabilityController.getObservers
      : deps.agent.observers,
    ...(adapters
      ? {
          loadAttachmentInputs: async (override?: AgentModelOverride) => {
            if (override) throw new ChatRejected(400, { reasonCode: "MODEL_OVERRIDE_INVALID" });
            return adapters.attachmentInputs ?? {};
          },
          loadRunModels: async (
            _agentId: string,
            _meter?: AgentMeter,
            modelOverride?: AgentModelOverride,
          ) => {
            if (modelOverride) {
              throw new ChatRejected(400, { reasonCode: "MODEL_OVERRIDE_INVALID" });
            }
            return adapters;
          },
          loadRegressionModels: async () => ({ adapter: adapters.adapter }),
          loadEvaluationModel: async () => adapters.adapter,
        }
      : createAgentModelSource(
          { db, fieldCryptoKeyRing },
          deps.modelAllowedHosts,
          deps.ollamaBaseUrl,
          deps.objectStorage?.publicEndpoint,
        )),
  };
  const runtime = createApiRuntime({
    excel,
    db,
    redis: deps.redis,
    authSecret: deps.authSecret,
    identityProviders: deps.identityProviders,
    appUrl: deps.appUrl,
    trustedOrigins: deps.trustedOrigins,
    mail: deps.mail,
    fieldCryptoKeyRing,
    jobHandlerRegistry: deps.jobHandlerRegistry,
    syncExportMaxRows: deps.syncExportMaxRows,
    asyncImportThresholdBytes: deps.asyncImportThresholdBytes,
    sseLimits: deps.sseLimits,
    objectStorage: deps.objectStorage,
    fileScanner: deps.fileScanner,
    rateLimit: deps.rateLimit,
    enableDemoModules: deps.enableDemoModules,
    webhooks: deps.webhooks,
    meteringEnabled: deps.meteringEnabled,
    agentEnabled: !!deps.agent,
    ollamaBaseUrl: deps.ollamaBaseUrl,
    modelAllowedHosts: deps.modelAllowedHosts,
    agent: agentConfig,
    permissionCodes:
      deps.permissionCodes ?? getPermissionCodes({ includeDemoModules: deps.enableDemoModules }),
  });
  const metrics = createApiMetrics(deps.metrics, { ...deps, eventHub: runtime.eventHub });
  const probeRedis = createRedisMonitorClient(deps.redis);

  const apiSecureHeaders = secureHeaders({
    ...BASE_SECURE_HEADERS,
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      objectSrc: ["'none'"],
    },
  });

  const scalarSecureHeaders = secureHeaders({
    ...BASE_SECURE_HEADERS,
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      imgSrc: ["'self'", "data:", "https:"],
      fontSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
    },
  });

  const bullBoardSecureHeaders = secureHeaders({
    ...BASE_SECURE_HEADERS,
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
    },
  });

  app.use("*", requestId());
  app.use("*", httpInstrumentationMiddleware());
  if (metrics) app.use("*", metrics.middleware);
  app.use("*", requestLoggerMiddleware({ logger: deps.logger }));
  app.use("/api/*", createRequestPreferencesMiddleware(runtime.settings));

  app.use("*", async (c, next) => {
    c.set("clientIp", extractClientIp(c.req.raw.headers, trustedProxies, tryGetRemoteAddress(c)));
    await next();
  });

  app.use("/reference", scalarSecureHeaders);
  app.use("/reference/*", scalarSecureHeaders);
  app.use(QUEUE_BOARD_BASE_PATH, bullBoardSecureHeaders);
  app.use(`${QUEUE_BOARD_BASE_PATH}/*`, bullBoardSecureHeaders);
  app.use(
    "*",
    except(
      ["/reference", "/reference/*", QUEUE_BOARD_BASE_PATH, `${QUEUE_BOARD_BASE_PATH}/*`],
      apiSecureHeaders,
    ),
  );

  if (deps.corsAllowedOrigins?.length) {
    app.use(
      "/api/*",
      createApiCorsMiddleware(deps.appUrl, deps.corsAllowedOrigins, deps.trustedOrigins),
    );
  }

  const limitStandard = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (c) => jsonHttpError(c, 413, ERROR_CODES.VALIDATION_ERROR, "errors.bodyTooLarge"),
  });
  const limitSkill = bodyLimit({
    maxSize: maxSkillRequestBytes,
    onError: (c) => jsonHttpError(c, 413, ERROR_CODES.VALIDATION_ERROR, "errors.skillBundleLimit"),
  });
  const limitDictation = bodyLimit({
    maxSize: VOICE_DICTATION_MAX_REQUEST_BYTES,
    onError: (c) => jsonHttpError(c, 413, ERROR_CODES.VALIDATION_ERROR, "errors.bodyTooLarge"),
  });
  app.use("/api/*", async (c, next) => {
    if (c.req.method === "POST" && c.req.path === "/api/agents/skills/import-file")
      return limitSkill(c, next);
    if (c.req.method === "POST" && c.req.path === "/api/agents/transcribe") {
      return limitDictation(c, next);
    }
    if (excel.isImport(c.req.method, c.req.path)) {
      // Do not run Hono's `bodyLimit()` on import uploads because it buffers chunked requests
      // into a single `Uint8Array` before `next()`. Reject oversized Content-Length upfront here
      // and enforce the exact 11 MiB raw body ceiling while streaming inside the multipart parser.
      const rawContentLength = c.req.header("content-length");
      if (rawContentLength !== undefined) {
        const parsedLength = Number(rawContentLength);
        if (Number.isFinite(parsedLength) && parsedLength > MAX_IMPORT_BODY_SIZE_BYTES) {
          return jsonHttpError(c, 413, ERROR_CODES.VALIDATION_ERROR, "errors.importBodyTooLarge", {
            maxMb: MAX_IMPORT_BODY_SIZE_BYTES / 1024 / 1024,
          });
        }
      }
      return next();
    }
    return limitStandard(c, next);
  });

  app.use("/api/auth-config", runtime.publicRateLimit);

  mountOpenApiRoutes(app, runtime, {
    excel,
    healthDeps: {
      pool: deps.pool,
      checkRedis: () => checkRedisHealth(probeRedis),
      objectStorage: runtime.objectStorage,
      isDraining: () => draining,
    },
    captchaPublicConfig: deps.captchaPublicConfig,
    aiEnabled: !!deps.agent,
    loadAttachmentInputs: agentConfig?.loadAttachmentInputs,
    meteringEnabled: deps.meteringEnabled !== false,
    phoenixUrl: observabilityController
      ? () => observabilityController.getObservers().phoenix?.url
      : staticObservers?.phoenix?.url,
    observability: observabilityController
      ? {
          observerAllowedHosts: deps.agent?.observerAllowedHosts,
          envObservers: staticObservers,
          onUpdated: () => observabilityController.notifyChanged(),
        }
      : undefined,
    skillSource: {
      allowedHosts: deps.agent?.skillAllowedHosts,
      sourceFetch: deps.agent?.skillSourceFetch,
    },
    sandboxRunner: deps.agent?.sandboxRunner,
    sandboxAllowedHosts: deps.agent?.sandboxAllowedHosts,
    mcpAllowedHosts: deps.agent?.mcpAllowedHosts,
    captcha: deps.captcha,
    sseHeartbeatMs: deps.sseHeartbeatMs,
    sseSessionCheckIntervalMs: deps.sseSessionCheckIntervalMs,
    enableDemoModules: deps.enableDemoModules,
  });

  app.route("/", createQueueBoardRoute(runtime));
  const agent = agentConfig && mountAgentChat(app, runtime, agentConfig, deps.authSecret);

  const scrape = metrics?.scrape;
  if (scrape) {
    app.get("/metrics", async (c) => {
      c.header("Cache-Control", "no-store");
      const body = await scrape(c.req.header("authorization"));
      if (body === undefined) {
        c.header("WWW-Authenticate", 'Bearer realm="metrics"');
        return c.body(null, 401);
      }
      c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
      return c.body(body, 200);
    });
  }

  for (const path of ["/doc", "/reference"]) {
    app.use(path, async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    if ((deps.production ?? process.env.NODE_ENV === "production") && !deps.openapiPublic) {
      app.use(path, ...runtime.protect({ superAdminOnly: true, blockImpersonation: true }));
    }
  }
  app.doc31("/doc", OPENAPI_DOCUMENT_CONFIG);
  app.get(
    "/reference",
    Scalar({
      url: "/doc",
      pageTitle: "Tenson API Reference",
    }),
  );

  app.notFound((c) => jsonHttpError(c, 404, ERROR_CODES.NOT_FOUND, "errors.routeNotFound"));

  app.onError((err, c) => {
    const resolved = resolveHttpError(err, getRequestPreferences(c).locale);
    if (resolved.status === 429 && resolved.messageParams?.retryAfter) {
      const seconds = String(resolved.messageParams.retryAfter);
      c.header("Retry-After", seconds);
      c.header("RateLimit-Reset", seconds);
      c.header("RateLimit-Remaining", "0");
    }
    if (resolved.status >= 500) {
      const auth = c.get("auth");
      captureApiException(err, {
        requestId: c.get("requestId"),
        userId: auth?.userId ?? null,
        impersonatedBy: auth?.impersonatedBy ?? null,
        method: c.req.method,
        path: c.req.path,
        scope: "http:onError",
        extra: {
          status: resolved.status,
          code: resolved.code,
        },
      });
    }
    return jsonHttpError(
      c,
      resolved.status,
      resolved.code,
      resolved.messageKey,
      resolved.messageParams,
    );
  });

  return {
    app,
    runtime,
    async startObservability() {
      await observabilityController?.start();
    },
    markDraining: () => {
      draining = true;
    },
    async drainConnections() {
      await Promise.all([runtime.eventHub.drainStreams(), agent?.close()]);
    },
    close() {
      closePromise ??= (async () => {
        probeRedis.disconnect();
        try {
          await observabilityController?.close();
          await agent?.close();
          await runtime.close();
        } finally {
          await metrics?.close();
        }
      })();
      return closePromise;
    },
  };
}
