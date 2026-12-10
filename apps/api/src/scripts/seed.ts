import { loadAndParseSeedEnv } from "../env";
import { createBackingStores } from "../lib/bootstrap";
import { seedSystem } from "../lib/seed";
import { createAuth } from "../modules/sessions/engine";

async function main() {
  const env = loadAndParseSeedEnv();
  const stores = createBackingStores({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
  });

  const auth = createAuth({
    db: stores.db,
    redis: stores.redis,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
  });

  try {
    const result = await seedSystem({
      db: stores.db,
      auth,
      superAdmin: env.superAdmin,
    });

    console.info(
      `Seed completed: rootDept=${result.rootDepartment.id} (${result.rootDepartment.name}), ` +
        `permissions=${result.syncedPermissionCount}, ` +
        `superAdmin=${result.superAdminUsername} (${result.createdSuperAdmin ? "created" : "existing"})`,
    );
  } finally {
    await stores.close();
  }
}

await main();
