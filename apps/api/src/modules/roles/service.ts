import {
  assertDataScopeWithinActorScope,
  assertNotSuperAdminRole,
  assertPermissionsWithinActorScope,
  type Database,
  type DbSelectable,
  schema,
} from "@workspace/db";
import { type AuthzSnapshot, DATA_SCOPES, type DataScope } from "@workspace/shared";
import { and, asc, count, desc, eq, ilike, inArray, or } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { AuthzService } from "../authz/service";
import type { PermissionCatalogItemDto, RoleItemDto } from "./schema";

export interface ListRolesInput {
  page: number;
  pageSize: number;
  keyword?: string;
  status?: "active" | "disabled";
  sortBy: "createdAt" | "name" | "code" | "id";
  sortOrder: "asc" | "desc";
}

export interface CreateRoleInput {
  code: string;
  name: string;
  dataScope: DataScope;
  status: "active" | "disabled";
  permissionCodes: string[];
  customDeptIds: number[];
}

export interface UpdateRoleInput {
  id: number;
  name?: string;
  dataScope?: DataScope;
  status?: "active" | "disabled";
  permissionCodes?: string[];
  customDeptIds?: number[];
}

export interface RoleBindingsDetail {
  permissionCodes: string[];
  customDeptIds: number[];
}

/**
 * Batch-loads Permission codes and CUSTOM Department IDs grouped by `roleId` using Maps,
 * shared between Role hydration and User role-assignment validation.
 */
export async function loadRoleBindingsByRoleId(
  db: DbSelectable,
  roleIds: readonly number[],
): Promise<Map<number, RoleBindingsDetail>> {
  const result = new Map<number, RoleBindingsDetail>();
  if (roleIds.length === 0) return result;

  const [permRows, deptRows] = await Promise.all([
    db
      .select({
        roleId: schema.sysRolePermissions.roleId,
        code: schema.sysPermissions.code,
      })
      .from(schema.sysRolePermissions)
      .innerJoin(
        schema.sysPermissions,
        eq(schema.sysRolePermissions.permissionId, schema.sysPermissions.id),
      )
      .where(inArray(schema.sysRolePermissions.roleId, [...roleIds])),
    db
      .select({
        roleId: schema.sysRoleDepartments.roleId,
        deptId: schema.sysRoleDepartments.deptId,
      })
      .from(schema.sysRoleDepartments)
      .where(inArray(schema.sysRoleDepartments.roleId, [...roleIds])),
  ]);

  for (const roleId of roleIds) {
    result.set(roleId, { permissionCodes: [], customDeptIds: [] });
  }
  for (const row of permRows) {
    result.get(row.roleId)?.permissionCodes.push(row.code);
  }
  for (const row of deptRows) {
    result.get(row.roleId)?.customDeptIds.push(row.deptId);
  }

  return result;
}

export function createRoleService(db: Database, authzService: AuthzService) {
  async function hydrateRoles(roleRows: schema.RoleRow[]): Promise<RoleItemDto[]> {
    if (roleRows.length === 0) return [];
    const roleIds = roleRows.map((row) => row.id);

    const [bindingsByRole, userCountRows] = await Promise.all([
      loadRoleBindingsByRoleId(db, roleIds),
      db
        .select({
          roleId: schema.sysUserRoles.roleId,
          userCount: count(schema.sysUserRoles.userId),
        })
        .from(schema.sysUserRoles)
        .where(inArray(schema.sysUserRoles.roleId, roleIds))
        .groupBy(schema.sysUserRoles.roleId),
    ]);

    const userCountByRole = new Map<number, number>();
    for (const row of userCountRows) {
      userCountByRole.set(row.roleId, Number(row.userCount));
    }

    return roleRows.map((role) => {
      const detail = bindingsByRole.get(role.id);
      return {
        id: role.id,
        code: role.code,
        name: role.name,
        dataScope: role.dataScope,
        status: role.status,
        permissionCodes: [...(detail?.permissionCodes ?? [])].sort(),
        customDeptIds: [...(detail?.customDeptIds ?? [])].sort((a, b) => a - b),
        userCount: userCountByRole.get(role.id) ?? 0,
        createdAt: role.createdAt.toISOString(),
        updatedAt: role.updatedAt.toISOString(),
      };
    });
  }

  async function resolvePermissionIds(codes: readonly string[]): Promise<number[]> {
    const uniqueCodes = Array.from(new Set(codes));
    if (uniqueCodes.length === 0) return [];
    const rows = await db
      .select({ id: schema.sysPermissions.id, code: schema.sysPermissions.code })
      .from(schema.sysPermissions)
      .where(inArray(schema.sysPermissions.code, uniqueCodes));

    if (rows.length !== uniqueCodes.length) {
      const found = new Set(rows.map((r) => r.code));
      const missing = uniqueCodes.filter((c) => !found.has(c));
      throw DomainError.badRequest(`存在无效权限码：${missing.join(", ")}`);
    }

    return rows.map((r) => r.id);
  }

  async function validateCustomDepartmentIds(deptIds: readonly number[]): Promise<number[]> {
    const uniqueIds = Array.from(new Set(deptIds));
    if (uniqueIds.length === 0) return [];
    const rows = await db
      .select({ id: schema.sysDepartments.id })
      .from(schema.sysDepartments)
      .where(inArray(schema.sysDepartments.id, uniqueIds));

    if (rows.length !== uniqueIds.length) {
      throw DomainError.badRequest("自定义数据范围包含不存在的部门");
    }
    return uniqueIds;
  }

  return {
    async listPermissions(): Promise<PermissionCatalogItemDto[]> {
      const rows = await db
        .select()
        .from(schema.sysPermissions)
        .orderBy(asc(schema.sysPermissions.sortOrder), asc(schema.sysPermissions.id));

      return rows.map((row) => ({
        id: row.id,
        parentId: row.parentId,
        code: row.code,
        name: row.name,
        type: row.type,
        routeKey: row.routeKey,
        icon: row.icon,
        sortOrder: row.sortOrder,
      }));
    },

    async list(input: ListRolesInput) {
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = `%${input.keyword.trim()}%`;
        conditions.push(
          or(ilike(schema.sysRoles.name, pattern), ilike(schema.sysRoles.code, pattern)),
        );
      }
      if (input.status) {
        conditions.push(eq(schema.sysRoles.status, input.status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumn =
        input.sortBy === "createdAt"
          ? schema.sysRoles.createdAt
          : input.sortBy === "name"
            ? schema.sysRoles.name
            : input.sortBy === "code"
              ? schema.sysRoles.code
              : schema.sysRoles.id;
      const orderExpr = input.sortOrder === "desc" ? desc(sortColumn) : asc(sortColumn);

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysRoles).where(whereClause),
        db
          .select()
          .from(schema.sysRoles)
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.sysRoles.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: await hydrateRoles(rows),
        total: Number(totalResult[0]?.total ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async getById(id: number): Promise<RoleItemDto> {
      const [row] = await db
        .select()
        .from(schema.sysRoles)
        .where(eq(schema.sysRoles.id, id))
        .limit(1);
      if (!row) {
        throw DomainError.notFound("角色不存在");
      }
      const hydrated = await hydrateRoles([row]);
      return hydrated[0]!;
    },

    async create(input: CreateRoleInput, actor: AuthzSnapshot): Promise<RoleItemDto> {
      const normalizedCode = input.code.trim().toLowerCase();
      assertNotSuperAdminRole(normalizedCode);

      const uniquePermCodes = Array.from(new Set(input.permissionCodes));
      const effectiveCustomDeptIds =
        input.dataScope === DATA_SCOPES.CUSTOM ? Array.from(new Set(input.customDeptIds)) : [];

      assertPermissionsWithinActorScope(actor, uniquePermCodes);
      await assertDataScopeWithinActorScope(db, actor, input.dataScope, effectiveCustomDeptIds);

      const [existingCode] = await db
        .select({ id: schema.sysRoles.id })
        .from(schema.sysRoles)
        .where(eq(schema.sysRoles.code, normalizedCode))
        .limit(1);
      if (existingCode) {
        throw DomainError.conflict(`角色编码「${normalizedCode}」已存在`);
      }

      const [permissionIds, validDeptIds] = await Promise.all([
        resolvePermissionIds(uniquePermCodes),
        validateCustomDepartmentIds(effectiveCustomDeptIds),
      ]);

      const insertedRole = await db.transaction(async (tx) => {
        const [role] = await tx
          .insert(schema.sysRoles)
          .values({
            code: normalizedCode,
            name: input.name.trim(),
            dataScope: input.dataScope,
            status: input.status,
          })
          .returning();

        if (!role) {
          throw new Error("Failed to insert role");
        }

        if (permissionIds.length > 0) {
          await tx.insert(schema.sysRolePermissions).values(
            permissionIds.map((permissionId) => ({
              roleId: role.id,
              permissionId,
            })),
          );
        }

        if (validDeptIds.length > 0) {
          await tx.insert(schema.sysRoleDepartments).values(
            validDeptIds.map((deptId) => ({
              roleId: role.id,
              deptId,
            })),
          );
        }

        return role;
      });

      const hydrated = await hydrateRoles([insertedRole]);
      return hydrated[0]!;
    },

    async update(input: UpdateRoleInput, actor: AuthzSnapshot): Promise<RoleItemDto> {
      const current = await this.getById(input.id);
      assertNotSuperAdminRole(current.code);

      // Non-Super-Admin cannot touch a Role that already holds permissions/scopes beyond their own
      assertPermissionsWithinActorScope(actor, current.permissionCodes);
      await assertDataScopeWithinActorScope(db, actor, current.dataScope, current.customDeptIds);

      const nextDataScope = input.dataScope ?? current.dataScope;
      const nextPermCodes =
        input.permissionCodes !== undefined
          ? Array.from(new Set(input.permissionCodes))
          : current.permissionCodes;
      const nextCustomDeptIds =
        nextDataScope === DATA_SCOPES.CUSTOM
          ? Array.from(new Set(input.customDeptIds ?? current.customDeptIds))
          : [];

      assertPermissionsWithinActorScope(actor, nextPermCodes);
      await assertDataScopeWithinActorScope(db, actor, nextDataScope, nextCustomDeptIds);

      const [permissionIds, validDeptIds] = await Promise.all([
        input.permissionCodes !== undefined
          ? resolvePermissionIds(nextPermCodes)
          : Promise.resolve(null),
        input.dataScope !== undefined || input.customDeptIds !== undefined
          ? validateCustomDepartmentIds(nextCustomDeptIds)
          : Promise.resolve(null),
      ]);

      await db.transaction(async (tx) => {
        await tx
          .update(schema.sysRoles)
          .set({
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.dataScope !== undefined ? { dataScope: input.dataScope } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.sysRoles.id, input.id));

        if (permissionIds !== null) {
          await tx
            .delete(schema.sysRolePermissions)
            .where(eq(schema.sysRolePermissions.roleId, input.id));
          if (permissionIds.length > 0) {
            await tx.insert(schema.sysRolePermissions).values(
              permissionIds.map((permissionId) => ({
                roleId: input.id,
                permissionId,
              })),
            );
          }
        }

        if (validDeptIds !== null) {
          await tx
            .delete(schema.sysRoleDepartments)
            .where(eq(schema.sysRoleDepartments.roleId, input.id));
          if (validDeptIds.length > 0) {
            await tx.insert(schema.sysRoleDepartments).values(
              validDeptIds.map((deptId) => ({
                roleId: input.id,
                deptId,
              })),
            );
          }
        }
      });

      // Immediately refresh Authorization Snapshots for all Users holding this Role without ending Sessions
      await authzService.invalidateByRole(input.id);

      return this.getById(input.id);
    },

    async remove(id: number, actor: AuthzSnapshot): Promise<{ deleted: true; id: number }> {
      const current = await this.getById(id);
      assertNotSuperAdminRole(current.code);
      assertPermissionsWithinActorScope(actor, current.permissionCodes);
      await assertDataScopeWithinActorScope(db, actor, current.dataScope, current.customDeptIds);

      if (current.userCount > 0) {
        throw DomainError.conflict("该角色已分配给用户，请先解除用户角色绑定后再删除");
      }

      await db.delete(schema.sysRoles).where(eq(schema.sysRoles.id, id));
      return { deleted: true, id };
    },
  };
}

export type RoleService = ReturnType<typeof createRoleService>;
