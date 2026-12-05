import { randomBytes } from "node:crypto";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { type AuthInstance, createAuth } from "@workspace/auth/server";
import { createDb, createDbPool, type Database, migrateDatabase } from "@workspace/db";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { inject } from "vitest";

import { createApp } from "../app";
import { createRedisClient } from "../lib/redis";
import { seedSystem, type SeedSystemResult } from "../lib/seed";
import type { PublicCaptchaConfig } from "../modules/auth-config/route";
import { type AuthzService, createAuthzService } from "../modules/authz/service";

export const TEST_BASE_URL = "http://localhost:3000";
export const TEST_SECRET = "test_secret_with_at_least_32_characters_for_better_auth";

const PG_CREATE_DB_ADVISORY_LOCK = 84729103;
const REDIS_DB_SEQUENCE_KEY = "__test:redis_db_seq";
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
}

export function createTestSession(
  app: ReturnType<typeof createApp>,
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
      const headers: Record<string, string> = {
        cookie: serializeCookieJar(jar),
        ...extraHeaders,
      };
      if (body !== undefined) {
        headers["content-type"] = "application/json";
      }
      return Promise.resolve(
        app.request(path, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
      );
    },
  };

  return session;
}

export interface ApiTestHarnessOptions {
  /** Whether to clone/apply DB migrations. Defaults to true. */
  migrate?: boolean;
  /** Whether to run `seedSystem()` after initialization. Defaults to false. */
  seed?: boolean;
  /** Whether to stub Better Auth (for pure HTTP seam tests without auth). Defaults to false. */
  stubAuth?: boolean;
  /** Optional public CAPTCHA config forwarded to `createApp`. */
  captchaPublicConfig?: PublicCaptchaConfig;
}

export interface ApiTestHarness {
  pool: Pool;
  db: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService: AuthzService;
  app: ReturnType<typeof createApp>;
  seeded: SeedSystemResult | null;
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

function tryInjectProvidedContext(): {
  adminUri: string;
  templateDb: string;
  redisUrl: string;
} | null {
  try {
    const adminUri = inject("testPgAdminUri");
    const templateDb = inject("testPgTemplateDb");
    const redisUrl = inject("testRedisUrl");
    if (adminUri && redisUrl) {
      return { adminUri, templateDb, redisUrl };
    }
  } catch {
    // Running outside Vitest globalSetup: fall back to standalone containers.
  }
  return null;
}

async function createIsolatedDatabase(adminUri: string, templateDb?: string): Promise<string> {
  const dbName = `test_${randomBytes(6).toString("hex")}`;
  const adminPool = createDbPool(adminUri, { max: 1 });
  const client = await adminPool.connect();
  try {
    // Serialize CREATE DATABASE across parallel Vitest workers so PostgreSQL
    // never raises 55006 ("source database is being accessed by other users").
    await client.query("SELECT pg_advisory_lock($1)", [PG_CREATE_DB_ADVISORY_LOCK]);
    try {
      const templateClause = templateDb ? ` TEMPLATE "${templateDb}"` : "";
      await client.query(`CREATE DATABASE "${dbName}"${templateClause}`);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PG_CREATE_DB_ADVISORY_LOCK]);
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
    const seq = await allocator.incr(REDIS_DB_SEQUENCE_KEY);
    return ((seq - 1) % MAX_REDIS_WORKER_DBS) + 1;
  } finally {
    await allocator.quit();
  }
}

export async function createApiTestHarness(
  options: ApiTestHarnessOptions = {},
): Promise<ApiTestHarness> {
  const shouldMigrate = options.migrate ?? true;
  const shouldSeed = options.seed ?? false;
  const shouldStubAuth = options.stubAuth ?? false;

  const provided = tryInjectProvidedContext();
  let standalonePg: Awaited<ReturnType<PostgreSqlContainer["start"]>> | null = null;
  let standaloneRedis: Awaited<ReturnType<RedisContainer["start"]>> | null = null;
  let isolatedDbName: string | null = null;

  let pgUri: string;
  let redisUri: string;
  let needsMigration = shouldMigrate;

  if (provided) {
    const useTemplate = shouldMigrate && Boolean(provided.templateDb);
    const [dbName, redisDbIndex] = await Promise.all([
      createIsolatedDatabase(provided.adminUri, useTemplate ? provided.templateDb : undefined),
      allocateRedisDbIndex(provided.redisUrl),
    ]);
    isolatedDbName = dbName;
    pgUri = withPgDatabase(provided.adminUri, dbName);
    redisUri = withRedisDatabase(provided.redisUrl, redisDbIndex);
    needsMigration = shouldMigrate && !useTemplate;
  } else {
    [standalonePg, standaloneRedis] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);
    pgUri = standalonePg.getConnectionUri();
    redisUri = standaloneRedis.getConnectionUrl();
  }

  const pool = createDbPool(pgUri);
  const db = createDb(pool);
  const redis = createRedisClient(redisUri);

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    await redis.flushdb().catch(() => undefined);
    await Promise.allSettled([redis.quit(), pool.end()]);
    if (provided && isolatedDbName) {
      await dropIsolatedDatabase(provided.adminUri, isolatedDbName).catch(() => undefined);
    }
    if (standalonePg || standaloneRedis) {
      await Promise.allSettled([standalonePg?.stop(), standaloneRedis?.stop()]);
    }
  };

  try {
    await redis.flushdb();
    if (needsMigration) {
      await migrateDatabase(db);
    }

    const auth: AuthInstance = shouldStubAuth
      ? ({} as AuthInstance)
      : createAuth({
          db,
          redis,
          secret: TEST_SECRET,
          baseURL: TEST_BASE_URL,
        });

    const authzService = createAuthzService(db, redis);
    const app = createApp({
      pool,
      db,
      redis,
      auth,
      authzService,
      captchaPublicConfig: options.captchaPublicConfig,
    });

    const seeded = shouldSeed ? await seedSystem({ db, auth }) : null;

    let ipCounter = 0;
    const signIn: ApiTestHarness["signIn"] = async (username, password, signInOptions) => {
      ipCounter += 1;
      const ip = signInOptions?.ip ?? `198.51.100.${((ipCounter - 1) % 254) + 1}`;
      const res = await app.request("/api/auth/sign-in/username", {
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
      redis,
      auth,
      authzService,
      app,
      seeded,
      signIn,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
