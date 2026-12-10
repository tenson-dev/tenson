import { type Database, schema, seedRbacCore, type SeedRbacCoreResult } from "@workspace/db";
import { eq, or } from "drizzle-orm";

import { createInitialSuperAdminUser } from "../modules/sessions/authentication";
import type { AuthInstance } from "../modules/sessions/engine";

export interface SeedSuperAdminOptions {
  username?: string;
  email?: string;
  password?: string;
  name?: string;
}

export interface SeedSystemOptions {
  db: Database;
  auth: AuthInstance;
  superAdmin?: SeedSuperAdminOptions;
}

export interface SeedSystemResult extends SeedRbacCoreResult {
  superAdminUserId: string;
  superAdminUsername: string;
  createdSuperAdmin: boolean;
}

/**
 * Idempotently seeds root Department, code-owned Permissions, built-in `super_admin` Role,
 * and the initial Super Admin User. Safe to execute repeatedly: never creates duplicate rows
 * and preserves custom role/permission bindings.
 */
export async function seedSystem(options: SeedSystemOptions): Promise<SeedSystemResult> {
  const core = await seedRbacCore(options.db);

  const username = (options.superAdmin?.username ?? "admin").trim().toLowerCase();
  const email = (options.superAdmin?.email ?? "admin@example.com").trim().toLowerCase();
  const password = options.superAdmin?.password ?? "Admin123!";
  const name = (options.superAdmin?.name ?? "超级管理员").trim();

  const existingUsers = await options.db
    .select({ id: schema.user.id, deptId: schema.user.deptId })
    .from(schema.user)
    .where(or(eq(schema.user.username, username), eq(schema.user.email, email)))
    .limit(1);

  let superAdminUserId: string;
  let createdSuperAdmin = false;

  const existing = existingUsers[0];
  if (existing) {
    superAdminUserId = existing.id;
    if (existing.deptId === null) {
      await options.db
        .update(schema.user)
        .set({ deptId: core.rootDepartment.id })
        .where(eq(schema.user.id, existing.id));
    }
  } else {
    const created = await createInitialSuperAdminUser(options.auth, {
      email,
      password,
      name,
      username,
      deptId: core.rootDepartment.id,
    });
    superAdminUserId = created.user.id;
    createdSuperAdmin = true;
  }

  await options.db
    .insert(schema.sysUserRoles)
    .values({
      userId: superAdminUserId,
      roleId: core.superAdminRole.id,
    })
    .onConflictDoNothing();

  return {
    ...core,
    superAdminUserId,
    superAdminUsername: username,
    createdSuperAdmin,
  };
}
