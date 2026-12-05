import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { serve } from "@hono/node-server";
import { createAuth } from "@workspace/auth/server";
import { createDb, createDbPool } from "@workspace/db";

import { createApp } from "./app";
import { parseEnv } from "./env";
import { createRedisClient } from "./lib/redis";

function loadWorkspaceEnvFile() {
  const envPath = resolve(import.meta.dirname, "../../../.env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

loadWorkspaceEnvFile();

const env = parseEnv(process.env);
const pool = createDbPool(env.DATABASE_URL);
const db = createDb(pool);
const redis = createRedisClient(env.REDIS_URL);
const auth = createAuth({
  db,
  redis,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: Array.from(new Set([env.APP_URL, env.BETTER_AUTH_URL])),
});
const app = createApp({ pool, redis, auth });

serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    console.info(`api listening on http://localhost:${info.port}`);
  },
);
