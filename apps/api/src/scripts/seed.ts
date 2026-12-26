import { createDb, createDbPool } from "@tenson/db";

import { loadAndParseSeedEnv } from "../env";
import { seedSystem } from "../lib/runtime/seed";

async function main() {
  const env = loadAndParseSeedEnv();
  const pool = createDbPool(env.DATABASE_URL, env.dbPool);

  try {
    const result = await seedSystem({
      db: createDb(pool),
      superAdmin: env.superAdmin,
      includeDemoModules: env.ENABLE_DEMO_MODULES,
    });

    console.info(
      `Seed completed: rootDept=${result.rootDepartment.id} (${result.rootDepartment.name}), ` +
        `permissions=${result.syncedPermissionCount}, ` +
        `superAdmin=${result.superAdminUsername} (${result.createdSuperAdmin ? "created" : "existing"})`,
    );
  } finally {
    await pool.end();
  }
}

await main();
