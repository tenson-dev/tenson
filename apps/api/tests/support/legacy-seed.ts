import { randomUUID } from "node:crypto";

import { type Database, type DbPool, seedRbacCore, type SeedRbacCoreResult } from "@workspace/db";

import { DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD } from "../../src/env";
import { seedUserRoleBinding } from "../../src/modules/authz/bindings";
import { prepareUserInsert } from "../../src/modules/sessions/credentials";

export interface LegacyUserInput {
  username: string;
  email: string;
  password: string;
  name: string;
  deptId?: number | null;
  banned?: boolean;
  banReason?: string | null;
  locale?: string | null;
  timezone?: string | null;
  createdBy?: string | null;
}

/**
 * Test-only helper for pre-0025 migration upgrade tests where `sys_users` does not yet have
 * `deleted_at`. Keeps legacy schema branches completely out of production `seedSystem`, while
 * preserving `NULL` semantics for unspecified `locale` and `timezone`.
 */
export async function insertPreSoftDeleteUser(
  pool: DbPool,
  input: LegacyUserInput,
): Promise<{ id: string }> {
  const id = randomUUID();
  const prepared = await prepareUserInsert({
    id,
    username: input.username.trim().toLowerCase(),
    email: input.email.trim().toLowerCase(),
    password: input.password,
    name: input.name,
    deptId: input.deptId ?? null,
    banned: input.banned,
    banReason: input.banReason ?? null,
    createdBy: input.createdBy ?? null,
  });
  await pool.query(
    `INSERT INTO sys_users (id, name, email, username, password_hash, banned, ban_reason, dept_id, locale, timezone, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      prepared.id,
      prepared.name,
      prepared.email,
      prepared.username,
      prepared.passwordHash,
      prepared.banned ?? false,
      prepared.banReason ?? null,
      prepared.deptId ?? null,
      input.locale ?? null,
      input.timezone ?? null,
      prepared.createdBy ?? null,
    ],
  );
  return { id };
}

export async function seedPreSoftDeleteSystem(options: {
  db: Database;
  pool: DbPool;
  superAdmin?: { username?: string; email?: string; password?: string; name?: string };
}): Promise<SeedRbacCoreResult & { superAdminUserId: string; superAdminUsername: string }> {
  const core = await seedRbacCore(options.db);
  const username = (options.superAdmin?.username ?? "admin").trim().toLowerCase();
  const email = (options.superAdmin?.email ?? "admin@example.com").trim().toLowerCase();
  const password = options.superAdmin?.password ?? DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD;
  const name = (options.superAdmin?.name ?? "超级管理员").trim();

  const { id: superAdminUserId } = await insertPreSoftDeleteUser(options.pool, {
    username,
    email,
    password,
    name,
    deptId: core.rootDepartment.id,
  });

  await options.db.transaction(async (tx) => {
    await seedUserRoleBinding(tx, { userId: superAdminUserId, roleId: core.superAdminRole.id });
  });

  return {
    ...core,
    superAdminUserId,
    superAdminUsername: username,
  };
}
