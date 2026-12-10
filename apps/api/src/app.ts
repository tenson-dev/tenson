import { httpInstrumentationMiddleware } from "@hono/otel";
import { Scalar } from "@scalar/hono-api-reference";
import {
  type AuthInstance,
  DEFAULT_TRUSTED_PROXIES,
  extractClientIp,
} from "@workspace/auth/server";
import { createDb, type Database, type DbPool, type FieldCryptoKeyRing } from "@workspace/db";
import { ERROR_CODES } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { except } from "hono/combine";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import type { Redis } from "ioredis";
import type { Logger } from "pino";

import { resolveFieldCryptoKeyRing } from "./env";
import { resolveHttpError } from "./lib/errors";
import { captureApiException } from "./lib/observability";
import {
  type AppBindings,
  createOpenAPIApp,
  OPENAPI_DOCUMENT_CONFIG,
  tryGetRemoteAddress,
} from "./lib/openapi";
import { type ApiRuntime, createApiRuntime } from "./lib/runtime";
import type { ApiRateLimitConfig } from "./middlewares/rate-limit";
import { requestLoggerMiddleware } from "./middlewares/request-logger";
import { createAuthConfigRoute, type PublicCaptchaConfig } from "./modules/auth-config/route";
import { createAuthzRoute } from "./modules/authz/route";
import { type AuthzService, createAuthzService } from "./modules/authz/service";
import { createConfigsRoute } from "./modules/configs/route";
import type { ConfigRuntimeReader } from "./modules/configs/service";
import { createDepartmentsRoute } from "./modules/departments/route";
import { createDictionariesRoute } from "./modules/dictionaries/route";
import type { RealtimeEventHub } from "./modules/events/hub";
import { createEventsRoute } from "./modules/events/route";
import { DEFAULT_SYNC_EXPORT_MAX_ROWS } from "./modules/excel";
import {
  createExportsRoute,
  type ExportDefinitionRegistry,
  type ExportsModule,
} from "./modules/exports";
import { createHealthRoute } from "./modules/health/route";
import type { JobsModule } from "./modules/jobs";
import { createQueueBoardRoute, QUEUE_BOARD_BASE_PATH } from "./modules/jobs/board";
import type { JobHandlerRegistry } from "./modules/jobs/registry";
import { createJobsRoute } from "./modules/jobs/route";
import { createLogsRoute } from "./modules/logs/route";
import { createMeRoute } from "./modules/me/route";
import { createCacheMonitorRoute } from "./modules/monitor/cache/route";
import { createOnlineMonitorRoute } from "./modules/monitor/online/route";
import { createServerMonitorRoute } from "./modules/monitor/server/route";
import { createNoticesRoute } from "./modules/notices/route";
import { createRolesRoute } from "./modules/roles/route";
import { createPasswordRecoveryRoute } from "./modules/sessions/password-recovery-route";
import { createSessionsRoute } from "./modules/sessions/route";
import {
  createStorageRoute,
  createUnconfiguredObjectStorageClient,
  type FileStorageService,
  type ObjectStorageClient,
} from "./modules/storage";
import { createUsersRoute } from "./modules/users/route";

export interface AppDeps {
  pool: DbPool;
  db?: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService?: AuthzService;
  captchaPublicConfig?: PublicCaptchaConfig;
  trustedProxies?: string[];
  fieldCryptoKeyRing?: FieldCryptoKeyRing;
  eventHub?: RealtimeEventHub;
  sseHeartbeatMs?: number;
  rateLimit?: ApiRateLimitConfig;
  jobHandlerRegistry?: JobHandlerRegistry;
  exportRegistry?: ExportDefinitionRegistry;
  jobsModule?: JobsModule;
  exportsModule?: ExportsModule;
  syncExportMaxRows?: number;
  objectStorage?: ObjectStorageClient;
  fileStorage?: FileStorageService;
  configReader?: ConfigRuntimeReader;
  logger?: Logger;
  isDraining?: () => boolean;
}

export interface ApiAppInstance {
  app: ReturnType<typeof createOpenAPIApp>;
  runtime: ApiRuntime;
  markDraining: () => void;
  close: () => Promise<void>;
}

const BASE_SECURE_HEADERS = {
  xContentTypeOptions: "nosniff",
  xFrameOptions: "DENY",
  referrerPolicy: "strict-origin-when-cross-origin",
  xXssProtection: "0",
} as const;

function mountOpenApiRoutes(
  app: ReturnType<typeof createOpenAPIApp>,
  runtime: ApiRuntime,
  options: {
    healthDeps: { pool: DbPool; redis: Redis; isDraining?: () => boolean };
    captchaPublicConfig?: PublicCaptchaConfig;
    sseHeartbeatMs?: number;
  },
) {
  app.route("/", createHealthRoute(options.healthDeps));
  app.route("/", createAuthConfigRoute(options.captchaPublicConfig));
  app.route("/", createPasswordRecoveryRoute(runtime));
  app.route("/", createMeRoute(runtime));
  app.route("/", createAuthzRoute(runtime));
  app.route("/", createDepartmentsRoute(runtime));
  app.route("/", createDictionariesRoute(runtime));
  app.route("/", createConfigsRoute(runtime));
  app.route("/", createNoticesRoute(runtime));
  app.route("/", createRolesRoute(runtime));
  app.route("/", createUsersRoute(runtime));
  app.route("/", createSessionsRoute(runtime));
  app.route("/", createLogsRoute(runtime));
  app.route("/", createOnlineMonitorRoute(runtime));
  app.route("/", createCacheMonitorRoute(runtime));
  app.route("/", createServerMonitorRoute(runtime));
  app.route("/", createJobsRoute(runtime));
  app.route("/", createStorageRoute(runtime));
  app.route("/", createExportsRoute(runtime));
  app.route("/", createEventsRoute(runtime, { heartbeatMs: options.sseHeartbeatMs }));
}

export function createAppWithRuntime(deps: AppDeps): ApiAppInstance {
  const app = createOpenAPIApp();
  let draining = false;
  const db = deps.db ?? createDb(deps.pool);
  const authzService = deps.authzService ?? createAuthzService(db, deps.redis);
  const fieldCryptoKeyRing = resolveFieldCryptoKeyRing(deps.fieldCryptoKeyRing);
  const trustedProxies = deps.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const runtime = createApiRuntime({
    db,
    redis: deps.redis,
    auth: deps.auth,
    authzService,
    fieldCryptoKeyRing,
    eventHub: deps.eventHub,
    jobHandlerRegistry: deps.jobHandlerRegistry,
    exportRegistry: deps.exportRegistry,
    jobsModule: deps.jobsModule,
    exportsModule: deps.exportsModule,
    syncExportMaxRows: deps.syncExportMaxRows,
    objectStorage: deps.objectStorage,
    fileStorage: deps.fileStorage,
    configReader: deps.configReader,
    rateLimit: deps.rateLimit,
  });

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
  app.use("*", requestLoggerMiddleware({ logger: deps.logger }));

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

  // Guard standard JSON API endpoints against oversized payloads (streaming Excel import has its own limit).
  app.use(
    "/api/*",
    except(
      "/api/users/import",
      bodyLimit({
        maxSize: 2 * 1024 * 1024,
        onError: (c) =>
          c.json(
            {
              code: ERROR_CODES.VALIDATION_ERROR,
              message: "请求体体积超过允许上限（最大 2 MB）",
              requestId: c.get("requestId"),
            },
            413,
          ),
      }),
    ),
  );

  app.use("/api/auth-config", runtime.publicRateLimit);

  // Password recovery and admin actions must enter through the application's policy and audit routes.
  app.use("/api/auth/*", async (c, next) => {
    const normalizedPath = c.req.path.replace(/\/{2,}/g, "/").toLowerCase();
    if (normalizedPath === "/api/auth/admin" || normalizedPath.startsWith("/api/auth/admin/")) {
      return c.json(
        {
          code: ERROR_CODES.FORBIDDEN,
          message: "Direct access to Better Auth admin endpoints is forbidden",
          requestId: c.get("requestId"),
        },
        403,
      );
    }
    if (normalizedPath.replace(/\/$/, "") === "/api/auth/request-password-reset") {
      return c.json(
        {
          code: ERROR_CODES.FORBIDDEN,
          message: "Use the corresponding application API",
          requestId: c.get("requestId"),
        },
        403,
      );
    }
    await next();
    return undefined;
  });

  // Mount Better Auth handler for sign-in, sign-out, session, etc.
  app.on(["POST", "GET"], "/api/auth/*", (c) => deps.auth.handler(c.req.raw));

  mountOpenApiRoutes(app, runtime, {
    healthDeps: {
      pool: deps.pool,
      redis: deps.redis,
      isDraining: () => draining || Boolean(deps.isDraining?.()),
    },
    captchaPublicConfig: deps.captchaPublicConfig,
    sseHeartbeatMs: deps.sseHeartbeatMs,
  });
  app.route("/", createQueueBoardRoute(runtime));

  app.doc31("/doc", OPENAPI_DOCUMENT_CONFIG);
  app.get(
    "/reference",
    Scalar({
      url: "/doc",
      pageTitle: "TanStack Admin API Reference",
    }),
  );

  app.notFound((c) =>
    c.json(
      {
        code: ERROR_CODES.NOT_FOUND,
        message: "Route not found",
        requestId: c.get("requestId"),
      },
      404,
    ),
  );

  app.onError((err, c) => {
    const resolved = resolveHttpError(err);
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
    return c.json(
      {
        code: resolved.code,
        message: resolved.message,
        requestId: c.get("requestId"),
      },
      resolved.status,
    );
  });

  return {
    app,
    runtime,
    markDraining: () => {
      draining = true;
    },
    close: () => runtime.close(),
  };
}

export function createApp(deps: AppDeps): ReturnType<typeof createOpenAPIApp> {
  return createAppWithRuntime(deps).app;
}

/**
 * Assembles the static OpenAPI 3.1 contract document without instantiating PostgreSQL pools,
 * Redis clients, BullMQ queues, Bull Board static adapters, or production crypto rings.
 * Safe to invoke under `NODE_ENV=production` during CI / container builds (ADR-0002).
 */
export function createOpenApiDocument() {
  const app = createOpenAPIApp();
  const inertRuntime: ApiRuntime = {
    db: undefined as unknown as Database,
    redis: undefined as unknown as Redis,
    auth: undefined as unknown as AuthInstance,
    authzService: undefined as unknown as AuthzService,
    sessionGovernance: undefined as unknown as ApiRuntime["sessionGovernance"],
    fieldCryptoKeyRing: undefined as unknown as FieldCryptoKeyRing,
    eventHub: undefined as unknown as RealtimeEventHub,
    jobsModule: { service: undefined } as unknown as JobsModule,
    exportsModule: { service: undefined } as unknown as ExportsModule,
    syncExportMaxRows: DEFAULT_SYNC_EXPORT_MAX_ROWS,
    objectStorage: createUnconfiguredObjectStorageClient(),
    fileStorage: undefined as unknown as FileStorageService,
    configReader: undefined as unknown as ConfigRuntimeReader,
    publicRateLimit: async (_c, next) => {
      await next();
    },
    publicSensitiveRateLimit: async (_c, next) => {
      await next();
    },
    protect: () => [] as MiddlewareHandler<AppBindings>[],
    startWorkers: async () => {
      throw new Error("startWorkers cannot be called on inert OpenAPI runtime");
    },
    close: async () => {},
  };

  mountOpenApiRoutes(app, inertRuntime, {
    healthDeps: {
      pool: undefined as unknown as DbPool,
      redis: undefined as unknown as Redis,
    },
  });

  return app.getOpenAPI31Document(OPENAPI_DOCUMENT_CONFIG);
}
