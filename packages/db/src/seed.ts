import { PERMISSION_CATALOG, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { eq, isNull, sql } from "drizzle-orm";

import type { Database } from "./client";
import { DEPT_TREE_ADVISORY_LOCK_KEY } from "./data-scope";
import { sysDepartments, type DepartmentRow } from "./schema/departments";
import { sysPermissions, sysRoles, type RoleRow } from "./schema/rbac";

export interface SeedRbacCoreResult {
  rootDepartment: DepartmentRow;
  superAdminRole: RoleRow;
  syncedPermissionCount: number;
}

/**
 * Idempotently initializes the root Department, code-owned Permission catalog, and built-in
 * `super_admin` Role without duplicating records or overwriting custom role/permission bindings.
 */
export async function seedRbacCore(db: Database): Promise<SeedRbacCoreResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${DEPT_TREE_ADVISORY_LOCK_KEY})`);

    // 1. Ensure root Department exists
    const existingRoots = await tx
      .select()
      .from(sysDepartments)
      .where(isNull(sysDepartments.parentId))
      .limit(1);

    let rootDepartment = existingRoots[0];
    if (!rootDepartment) {
      const [inserted] = await tx
        .insert(sysDepartments)
        .values({
          parentId: null,
          name: "总公司",
          path: "0",
          sortOrder: 0,
          status: "active",
        })
        .returning();

      if (!inserted) {
        throw new Error("Failed to insert root Department");
      }

      const [updated] = await tx
        .update(sysDepartments)
        .set({ path: String(inserted.id) })
        .where(eq(sysDepartments.id, inserted.id))
        .returning();

      if (!updated) {
        throw new Error("Failed to set ltree path on root Department");
      }
      rootDepartment = updated;
    }

    // 2. Sync code-owned Permission catalog (parent-before-child) into sys_permissions
    const codeToId = new Map<string, number>();
    for (const entry of PERMISSION_CATALOG) {
      const parentId = entry.parentCode ? (codeToId.get(entry.parentCode) ?? null) : null;
      const [upserted] = await tx
        .insert(sysPermissions)
        .values({
          parentId,
          code: entry.code,
          name: entry.name,
          type: entry.type,
          routeKey: entry.routeKey,
          icon: entry.icon,
          sortOrder: entry.sortOrder,
        })
        .onConflictDoUpdate({
          target: sysPermissions.code,
          set: {
            parentId,
            name: entry.name,
            type: entry.type,
            routeKey: entry.routeKey,
            icon: entry.icon,
            sortOrder: entry.sortOrder,
          },
        })
        .returning({ id: sysPermissions.id });

      if (!upserted) {
        throw new Error(`Failed to upsert permission ${entry.code}`);
      }
      codeToId.set(entry.code, upserted.id);
    }

    // 3. Ensure built-in `super_admin` Role exists
    await tx
      .insert(sysRoles)
      .values({
        code: SUPER_ADMIN_ROLE_CODE,
        name: "超级管理员",
        dataScope: "ALL",
        status: "active",
      })
      .onConflictDoNothing({ target: sysRoles.code });

    const [superAdminRole] = await tx
      .select()
      .from(sysRoles)
      .where(eq(sysRoles.code, SUPER_ADMIN_ROLE_CODE))
      .limit(1);

    if (!superAdminRole) {
      throw new Error("Failed to ensure built-in super_admin Role");
    }

    return {
      rootDepartment,
      superAdminRole,
      syncedPermissionCount: codeToId.size,
    };
  });
}
