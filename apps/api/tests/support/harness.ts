import { randomBytes, randomUUID } from "node:crypto";

import type { AnyTextAdapter, AttachmentInputs } from "@tenson/agent/server";
import { fakeMemoryModels } from "@tenson/agent/testing";
import {
  createDbPool,
  createFieldCryptoKeyRing,
  type Database,
  type DbPool,
  type FieldCryptoKeyRing,
  migrateDatabase,
  schema,
} from "@tenson/db";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { inject } from "vitest";

import { type AppDeps, createAppWithRuntime } from "../../src/app";
import {
  createMailNotificationAdapter,
  type MailNotificationAdapter,
} from "../../src/lib/infra/mail";
import { createRedisClient } from "../../src/lib/redis/client";
import type { BackgroundRuntime } from "../../src/lib/runtime/background-runtime";
import { createBackingStores } from "../../src/lib/runtime/bootstrap";
import { seedSystem, type SeedSystemResult } from "../../src/lib/runtime/seed";
import type { CaptchaConfig } from "../../src/middlewares/captcha";
import type { ApiRateLimitConfig } from "../../src/middlewares/rate-limit";
import type { PublicCaptchaConfig } from "../../src/modules/auth-config/route";
import type { AuthzService } from "../../src/modules/authz/service";
import type { RealtimeEventHub } from "../../src/modules/events/hub";
import type { ExportsModule } from "../../src/modules/exports";
import type { ImportsModule } from "../../src/modules/imports";
import type { JobsModule } from "../../src/modules/jobs";
import type { JobHandlerRegistry } from "../../src/modules/jobs/registry";
import { prepareUserInsert } from "../../src/modules/sessions/credentials";
import type { ObjectStorageClient } from "../../src/modules/storage";
import type { WebhooksModule } from "../../src/modules/webhooks";
import { openTestSseStream, type TestSseStream } from "./sse";

export { type ParsedSseChunk, SseStreamReader, type TestSseStream, waitForCondition } from "./sse";

export const TEST_BASE_URL = "http://localhost:3000";
export const TEST_SECRET = "test_auth_secret_with_at_least_32_characters";
export const TEST_FIELD_ENCRYPTION_KEY =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

const PG_CREATE_DB_ADVISORY_LOCK = 84729103;
const REDIS_DB_SEQUENCE_KEY = "__test:redis_db_seq";
const REDIS_DB_FREE_POOL_KEY = "__test:redis_free_dbs";
const MAX_REDIS_WORKER_DBS = 63;

/**
 * Applies `Set-Cookie` headers into a mutable cookie jar, respecting cookie deletions
 * (`Max-Age=0` or empty value) so multi-step flows like Impersonation never leak stale tokens.
 */
export function applySetCookies(jar: Map<string, string>, setCookies: string[]): void {
  for (const raw of setCookies) {
    const parts = raw.split(";").map((part) => part.trim());
    const [pair, ...attrs] = parts;
    if (!pair) continue;
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = pair.slice(0, eqIndex);
    const value = pair.slice(eqIndex + 1);
    const isExpired = value === "" || attrs.some((attr) => attr.toLowerCase() === "max-age=0");

    if (isExpired) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

export function serializeCookieJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

export function extractCookieHeader(response: Response): string {
  const jar = new Map<string, string>();
  applySetCookies(jar, response.headers.getSetCookie());
  return serializeCookieJar(jar);
}

export interface TestSession {
  readonly jar: Map<string, string>;
  readonly cookie: string;
  readonly headers: Headers;
  applySetCookies: (setCookies: string[]) => void;
  applyResponse: (response: Response) => Response;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  json: (
    path: string,
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) => Promise<Response>;
  openSseStream: (path?: string, headers?: RequestInit["headers"]) => Promise<TestSseStream>;
}

export function createTestSession(
  app: ReturnType<typeof createAppWithRuntime>["app"],
  initialSetCookies: string[] = [],
): TestSession {
  const jar = new Map<string, string>();
  applySetCookies(jar, initialSetCookies);

  const session: TestSession = {
    jar,
    get cookie() {
      return serializeCookieJar(jar);
    },
    get headers() {
      return new Headers({ cookie: serializeCookieJar(jar) });
    },
    applySetCookies(setCookies: string[]) {
      applySetCookies(jar, setCookies);
    },
    applyResponse(response: Response) {
      applySetCookies(jar, response.headers.getSetCookie());
      return response;
    },
    request(path: string, init?: RequestInit) {
      const headers = new Headers(init?.headers);
      const cookie = serializeCookieJar(jar);
      if (cookie && !headers.has("cookie")) {
        headers.set("cookie", cookie);
      }
      return Promise.resolve(app.request(path, { ...init, headers }));
    },
    json(path, method, body, extraHeaders) {
      const headers = new Headers(extraHeaders);
      const cookie = serializeCookieJar(jar);
      if (cookie && !headers.has("cookie")) {
        headers.set("cookie", cookie);
      }
      if (body !== undefined && !headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }
      return Promise.resolve(
        app.request(path, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
      );
    },
    openSseStream(path?: string, headers?: RequestInit["headers"]) {
      return openTestSseStream(
        (streamPath, init) => session.request(streamPath, init),
        path,
        headers,
      );
    },
  };

  return session;
}

export interface ApiTestHarnessOptions extends Pick<
  AppDeps,
  "excel" | "permissionCodes" | "identityProviders" | "modelAllowedHosts" | "ollamaBaseUrl"
> {
  agent?: Omit<NonNullable<AppDeps["agent"]>, "adapters"> & {
    adapter?: AnyTextAdapter;
    sampleRate?: number;
    attachmentInputs?: AttachmentInputs;
  };
  /** Whether to run `seedSystem()` after initialization. Defaults to false. */
  seed?: boolean;
  authSecret?: string;
  /** Optional public CAPTCHA config forwarded to `createAppWithRuntime`. */
  captchaPublicConfig?: PublicCaptchaConfig;
  captcha?: CaptchaConfig | null;
  trustedOrigins?: string[];
  corsAllowedOrigins?: string[];
  mail?: MailNotificationAdapter;
  /** Optional field crypto key ring override forwarded to `createAppWithRuntime`. */
  fieldCryptoKeyRing?: FieldCryptoKeyRing;
  /** Optional API rate-limit tier overrides forwarded to `createAppWithRuntime`. */
  rateLimit?: ApiRateLimitConfig;
  /** Optional demo/example module toggle forwarded to `createAppWithRuntime` and `seedSystem`. */
  enableDemoModules?: boolean;
  /** Optional SSE heartbeat interval override in milliseconds. */
  sseHeartbeatMs?: number;
  /** Optional SSE periodic Session liveness check interval override in milliseconds. */
  sseSessionCheckIntervalMs?: number;
  /** Optional SSE connection quota & replay buffer overrides. */
  sseLimits?: AppDeps["sseLimits"];
  /** Optional custom Scheduled Job handler registry override. */
  jobHandlerRegistry?: JobHandlerRegistry;
  /** Optional S3-compatible object storage client override (e.g. RustFS Testcontainer). */
  objectStorage?: ObjectStorageClient;
  fileScanner?: AppDeps["fileScanner"];
  knowledge?: AppDeps["knowledge"];
  /** Optional sync export row-count threshold override for tests. */
  syncExportMaxRows?: number;
  /** Optional async import byte threshold override for tests. */
  asyncImportThresholdBytes?: number;
  /** Optional Pino logger override forwarded to backing stores & HTTP request logger. */
  logger?: Logger;
  /** Optional slow-SQL threshold (ms) enabling production slow-SQL logging on the harness pool. */
  slowQueryThresholdMs?: number;
  domainEvents?: AppDeps["domainEvents"];
  notifications?: AppDeps["notifications"];
  webhooks?: AppDeps["webhooks"];
}

interface TestUserInput {
  username: string;
  name: string;
  email: string;
  password: string;
  deptId?: number;
}

export interface ApiTestHarness {
  pool: DbPool;
  db: Database;
  databaseUrl: string;
  redis: Redis;
  redisUri: string;
  authzService: AuthzService;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  eventHub: RealtimeEventHub;
  jobsModule: JobsModule;
  agentAutomations: ReturnType<typeof createAppWithRuntime>["runtime"]["agentAutomations"];
  exportsModule: ExportsModule;
  importsModule: ImportsModule;
  domainEventBus: BackgroundRuntime["domainEventBus"];
  notifications: BackgroundRuntime["notifications"];
  storageInspections: BackgroundRuntime["storageInspections"];
  settings: BackgroundRuntime["settings"];
  webhooksModule: WebhooksModule;
  objectStorage: ObjectStorageClient;
  fileStorage: ReturnType<typeof createAppWithRuntime>["runtime"]["fileStorage"];
  startWorkers: ReturnType<typeof createAppWithRuntime>["runtime"]["startWorkers"];
  drainConnections: ReturnType<typeof createAppWithRuntime>["drainConnections"];
  app: ReturnType<typeof createAppWithRuntime>["app"];
  seeded: SeedSystemResult | null;
  protect: ReturnType<typeof createAppWithRuntime>["runtime"]["protect"];
  mailQueue: ReturnType<typeof createAppWithRuntime>["runtime"]["mailQueue"];
  metering: ReturnType<typeof createAppWithRuntime>["runtime"]["metering"];
  createUser: (input: TestUserInput) => Promise<{ id: string }>;
  signIn: (username: string, password: string, options?: { ip?: string }) => Promise<TestSession>;
  dispose: () => Promise<void>;
}

function withPgDatabase(connectionUri: string, databaseName: string): string {
  const url = new URL(connectionUri);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

function withRedisDatabase(redisUrl: string, dbIndex: number): string {
  const url = new URL(redisUrl);
  url.pathname = `/${dbIndex}`;
  return url.toString();
}

async function createIsolatedDatabase(adminUri: string, templateDb: string): Promise<string> {
  const dbName = `test_${randomBytes(6).toString("hex")}`;
  const adminPool = createDbPool(adminUri, { max: 1 });
  const client = await adminPool.connect();
  try {
    // Serialize CREATE DATABASE across parallel Vitest workers so PostgreSQL
    // never raises 55006 ("source database is being accessed by other users").
    await client.query("SELECT pg_advisory_lock($1)", [PG_CREATE_DB_ADVISORY_LOCK]);
    try {
      await client.query(`CREATE DATABASE "${dbName}" TEMPLATE "${templateDb}"`);
    } finally {
      await client
        .query("SELECT pg_advisory_unlock($1)", [PG_CREATE_DB_ADVISORY_LOCK])
        .catch(() => undefined);
    }
  } finally {
    client.release();
    await adminPool.end();
  }
  return dbName;
}

async function dropIsolatedDatabase(adminUri: string, dbName: string): Promise<void> {
  const adminPool = createDbPool(adminUri, { max: 1 });
  try {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  } finally {
    await adminPool.end();
  }
}

async function allocateRedisDbIndex(redisUrl: string): Promise<number> {
  const allocator = createRedisClient(redisUrl);
  try {
    const recycled = await allocator.rpop(REDIS_DB_FREE_POOL_KEY);
    if (recycled !== null) {
      const parsed = Number.parseInt(recycled, 10);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_REDIS_WORKER_DBS) {
        return parsed;
      }
    }

    const seq = await allocator.incr(REDIS_DB_SEQUENCE_KEY);
    if (seq > MAX_REDIS_WORKER_DBS) {
      throw new Error(
        `Exhausted ${MAX_REDIS_WORKER_DBS} isolated Redis test databases; increase --databases in global-setup.ts`,
      );
    }
    return seq;
  } finally {
    await allocator.quit();
  }
}

async function releaseRedisDbIndex(redisUrl: string, dbIndex: number): Promise<void> {
  const allocator = createRedisClient(redisUrl);
  try {
    await allocator.lpush(REDIS_DB_FREE_POOL_KEY, String(dbIndex));
  } finally {
    await allocator.quit();
  }
}

export async function createApiTestHarness(
  options: ApiTestHarnessOptions = {},
): Promise<ApiTestHarness> {
  const shouldSeed = options.seed ?? false;

  const adminUri = inject("testPgAdminUri");
  const redisUrl = inject("testRedisUrl");
  const templateDb = inject("testPgTemplateDb");
  const [dbResult, redisIndexResult] = await Promise.allSettled([
    createIsolatedDatabase(adminUri, templateDb),
    allocateRedisDbIndex(redisUrl),
  ]);
  if (dbResult.status === "rejected" || redisIndexResult.status === "rejected") {
    await Promise.allSettled([
      dbResult.status === "fulfilled" && dropIsolatedDatabase(adminUri, dbResult.value),
      redisIndexResult.status === "fulfilled" &&
        releaseRedisDbIndex(redisUrl, redisIndexResult.value),
    ]);
    throw dbResult.status === "rejected"
      ? dbResult.reason
      : (redisIndexResult as PromiseRejectedResult).reason;
  }
  const pgUri = withPgDatabase(adminUri, dbResult.value);
  const redisUri = withRedisDatabase(redisUrl, redisIndexResult.value);

  const stores = createBackingStores({
    databaseUrl: pgUri,
    redisUrl: redisUri,
    slowQueryThresholdMs: options.slowQueryThresholdMs,
    logger: options.logger,
  });
  const { pool, db, redis } = stores;

  let closeRuntime: (() => Promise<void>) | null = null;
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    if (closeRuntime) {
      await closeRuntime().catch(() => undefined);
    }
    await redis.flushdb().catch(() => undefined);
    await Promise.allSettled([redis.quit(), pool.end()]);
    await Promise.allSettled([
      dropIsolatedDatabase(adminUri, dbResult.value),
      releaseRedisDbIndex(redisUrl, redisIndexResult.value),
    ]);
  };

  try {
    if (options.enableDemoModules) {
      await migrateDatabase(db, { includeDemoModules: true });
    }
    await redis.flushdb();
    const trustedOrigins = options.trustedOrigins ?? [TEST_BASE_URL];
    const authSecret = options.authSecret ?? TEST_SECRET;
    const mail = options.mail ?? createMailNotificationAdapter({ provider: "none", from: "" });
    const fieldCryptoKeyRing =
      options.fieldCryptoKeyRing ??
      createFieldCryptoKeyRing({
        primaryVersion: "v1",
        primaryKeyHex: TEST_FIELD_ENCRYPTION_KEY,
      });
    const appInstance = createAppWithRuntime({
      pool,
      db,
      redis,
      authSecret,
      identityProviders: options.identityProviders,
      agent: options.agent && {
        ...options.agent,
        adapters: options.agent.adapter && {
          adapter: options.agent.adapter,
          evaluationSampleRate: options.agent.sampleRate ?? 0,
          attachmentInputs: options.agent.attachmentInputs,
          memoryModels: fakeMemoryModels,
        },
      },
      ollamaBaseUrl: options.ollamaBaseUrl,
      modelAllowedHosts: options.modelAllowedHosts,
      appUrl: TEST_BASE_URL,
      mail,
      trustedOrigins,
      corsAllowedOrigins: options.corsAllowedOrigins,
      captcha: options.captcha,
      captchaPublicConfig: options.captchaPublicConfig,
      fieldCryptoKeyRing,
      jobHandlerRegistry: options.jobHandlerRegistry,
      excel: options.excel,
      permissionCodes: options.permissionCodes,
      environment: "test",
      objectStorage: options.objectStorage,
      fileScanner: options.fileScanner,
      knowledge: options.knowledge,
      syncExportMaxRows: options.syncExportMaxRows,
      asyncImportThresholdBytes: options.asyncImportThresholdBytes,
      sseHeartbeatMs: options.sseHeartbeatMs,
      sseSessionCheckIntervalMs: options.sseSessionCheckIntervalMs,
      sseLimits: options.sseLimits,
      rateLimit: options.rateLimit,
      enableDemoModules: options.enableDemoModules,
      domainEvents: options.domainEvents,
      notifications: options.notifications,
      webhooks: options.webhooks,
      logger: options.logger,
    });
    closeRuntime = appInstance.close;
    const { app, runtime } = appInstance;
    if (options.mail) await runtime.mailQueue.startWorker(options.mail, []).waitUntilReady();

    const seeded = shouldSeed
      ? await seedSystem({
          db,
          superAdmin: { password: "Admin123!" },
          includeDemoModules: options.enableDemoModules,
        })
      : null;
    const createUser: ApiTestHarness["createUser"] = async ({ password, ...input }) => {
      const id = randomUUID();
      await db.insert(schema.sysUsers).values(
        await prepareUserInsert({
          ...input,
          id,
          username: input.username.trim().toLowerCase(),
          email: input.email.trim().toLowerCase(),
          password,
        }),
      );
      return { id };
    };

    let ipCounter = 0;
    const signIn: ApiTestHarness["signIn"] = async (username, password, signInOptions) => {
      ipCounter += 1;
      const ip = signInOptions?.ip ?? `198.51.100.${((ipCounter - 1) % 254) + 1}`;
      const res = await app.request("/api/auth/sign-in", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_BASE_URL,
          "x-forwarded-for": ip,
        },
        body: JSON.stringify({ username, password }),
      });
      if (res.status !== 200) {
        const bodyText = await res.text().catch(() => "");
        throw new Error(`Test signIn(${username}) failed with HTTP ${res.status}: ${bodyText}`);
      }
      return createTestSession(app, res.headers.getSetCookie());
    };

    return {
      pool,
      db,
      databaseUrl: pgUri,
      redis,
      redisUri,
      authzService: runtime.authzService,
      fieldCryptoKeyRing,
      eventHub: runtime.eventHub,
      jobsModule: runtime.jobsModule,
      agentAutomations: runtime.agentAutomations,
      exportsModule: runtime.exportsModule,
      importsModule: runtime.importsModule,
      domainEventBus: runtime.domainEventBus,
      notifications: runtime.notifications,
      storageInspections: runtime.storageInspections,
      settings: runtime.settings,
      webhooksModule: runtime.webhooksModule,
      objectStorage: runtime.objectStorage,
      fileStorage: runtime.fileStorage,
      startWorkers: runtime.startWorkers,
      drainConnections: appInstance.drainConnections,
      app,
      seeded,
      protect: runtime.protect,
      mailQueue: runtime.mailQueue,
      metering: runtime.metering,
      createUser,
      signIn,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
