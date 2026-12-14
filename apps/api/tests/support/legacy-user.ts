import { randomUUID } from "node:crypto";

import { type Database, type DbPool, seedRbacCore } from "@workspace/db";

import { seedUserRoleBinding } from "../../src/modules/authz/bindings";
import { hashPassword } from "../../src/modules/sessions/password";

/** Fixtures for the post-0017 schema before credential lifecycle columns were added. */
export async function insertLegacyUser(
  pool: DbPool,
  input: { username: string; name: string; email: string; password: string; deptId: number },
) {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO sys_users(id, username, name, email, password_hash, dept_id) VALUES ($1, $2, $3, $4, $5, $6)",
    [id, input.username, input.name, input.email, await hashPassword(input.password), input.deptId],
  );
  return { id };
}

export async function seedLegacySuperAdmin(db: Database, pool: DbPool) {
  const { rootDepartment, superAdminRole } = await seedRbacCore(db);
  const { id: superAdminUserId } = await insertLegacyUser(pool, {
    username: "admin",
    name: "超级管理员",
    email: "admin@example.com",
    password: "Admin123!",
    deptId: rootDepartment.id,
  });
  await db.transaction((tx) =>
    seedUserRoleBinding(tx, { userId: superAdminUserId, roleId: superAdminRole.id }),
  );
  return { superAdminUserId, rootDepartment };
}
