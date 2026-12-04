import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { serve } from "@hono/node-server";
import { createDbPool } from "@workspace/db";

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
const redis = createRedisClient(env.REDIS_URL);
const app = createApp({ pool, redis });

serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    console.info(`@workspace/api listening on http://localhost:${info.port}`);
  },
);
