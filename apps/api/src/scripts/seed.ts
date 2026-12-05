import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { createAuth } from "@workspace/auth/server";
import { createDb, createDbPool } from "@workspace/db";

import { parseEnv } from "../env";
import { createRedisClient } from "../lib/redis";
import { seedSystem } from "../lib/seed";

function loadWorkspaceEnvFile() {
  const envPath = resolve(import.meta.dirname, "../../../../.env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

async function main() {
  loadWorkspaceEnvFile();
  const env = parseEnv(process.env);

  if (env.NODE_ENV === "production" && !process.env.SEED_SUPER_ADMIN_PASSWORD) {
    throw new Error("SEED_SUPER_ADMIN_PASSWORD must be explicitly set when seeding in production");
  }

  const pool = createDbPool(env.DATABASE_URL);
  const db = createDb(pool);
  const redis = createRedisClient(env.REDIS_URL);
  const auth = createAuth({
    db,
    redis,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
  });

  try {
    const result = await seedSystem({
      db,
      auth,
      superAdmin: {
        username: process.env.SEED_SUPER_ADMIN_USERNAME ?? "admin",
        email: process.env.SEED_SUPER_ADMIN_EMAIL ?? "admin@example.com",
        password: process.env.SEED_SUPER_ADMIN_PASSWORD ?? "Admin123!",
        name: process.env.SEED_SUPER_ADMIN_NAME ?? "超级管理员",
      },
    });

    console.info(
      `Seed completed: rootDept=${result.rootDepartment.id} (${result.rootDepartment.name}), ` +
        `permissions=${result.syncedPermissionCount}, ` +
        `superAdmin=${result.superAdminUsername} (${result.createdSuperAdmin ? "created" : "existing"})`,
    );
  } finally {
    await Promise.allSettled([redis.quit(), pool.end()]);
  }
}

await main();
