import { randomUUID } from "node:crypto";

import { type Database, schema, seedRbacCore, type SeedRbacCoreResult } from "@workspace/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";

import { DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD } from "../env";
import { seedUserRoleBinding } from "../modules/authz/bindings";
import { prepareUserInsert } from "../modules/sessions/credentials";

export interface SeedSuperAdminOptions {
  username?: string;
  email?: string;
  password?: string;
  name?: string;
}

export interface SeedSystemOptions {
  db: Database;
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
  const password = options.superAdmin?.password ?? DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD;
  const name = (options.superAdmin?.name ?? "超级管理员").trim();

  const { superAdminUserId, createdSuperAdmin } = await options.db.transaction(async (tx) => {
    const users = schema.sysUsers;
    // Upgrade-path tests may invoke seedSystem on pre-0025 schemas before `deleted_at` exists.
    const deletedAtCheck = await tx.execute<{ exists: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'sys_users'
          AND column_name = 'deleted_at'
      ) AS exists
    `);
    const hasDeletedAtColumn = Boolean(deletedAtCheck.rows[0]?.exists);
    const identityMatch = or(
      sql`lower(${users.username}) = ${username}`,
      sql`lower(${users.email}) = ${email}`,
    );
    const identity = hasDeletedAtColumn
      ? and(isNull(users.deletedAt), identityMatch)
      : identityMatch;
    const findExisting = () =>
      tx
        .select({ id: users.id, deptId: users.deptId })
        .from(users)
        .where(identity)
        .limit(1)
        .for("update");

    let [user] = await findExisting();
    let createdSuperAdmin = false;
    if (!user) {
      const prepared = await prepareUserInsert({
        id: randomUUID(),
        email,
        password,
        name,
        username,
        deptId: core.rootDepartment.id,
      });
      if (hasDeletedAtColumn) {
        [user] = await tx
          .insert(users)
          .values(prepared)
          .onConflictDoNothing()
          .returning({ id: users.id, deptId: users.deptId });
      } else {
        const inserted = await tx.execute<{ id: string; dept_id: number | null }>(sql`
          INSERT INTO sys_users (id, name, email, username, password_hash, dept_id)
          VALUES (
            ${prepared.id},
            ${prepared.name},
            ${prepared.email},
            ${prepared.username},
            ${prepared.passwordHash},
            ${prepared.deptId ?? null}
          )
          ON CONFLICT DO NOTHING
          RETURNING id, dept_id
        `);
        const row = inserted.rows[0];
        user = row ? { id: row.id, deptId: row.dept_id } : undefined;
      }
      createdSuperAdmin = Boolean(user);
      // Two Seed processes may both observe an empty table before the unique insert.
      if (!user) [user] = await findExisting();
    }

    if (!user) throw new Error("Unable to seed the initial Super Admin User");
    if (user.deptId === null) {
      await tx.update(users).set({ deptId: core.rootDepartment.id }).where(eq(users.id, user.id));
    }

    await seedUserRoleBinding(tx, { userId: user.id, roleId: core.superAdminRole.id });
    return { superAdminUserId: user.id, createdSuperAdmin };
  });

  return {
    ...core,
    superAdminUserId,
    superAdminUsername: username,
    createdSuperAdmin,
  };
}
