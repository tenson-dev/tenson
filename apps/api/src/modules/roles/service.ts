import { type Database, type DbSelectable, schema, matchesKeyword } from "@tenson/db";
import { type AuthzSnapshot, DATA_SCOPES } from "@tenson/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  countUsersByRoleId,
  hasUsersBoundToRole,
  loadRoleBindingsByRoleId,
  writeRoleBindings,
} from "../authz/bindings";
import { governableRoleFilter } from "../authz/governance";
import { assertRoleGovernableByActor, type AuthzService } from "../authz/service";
import type {
  roleListQuerySchema,
  createRoleBodySchema,
  updateRoleBodySchema,
  roleIdParamSchema,
  PermissionCatalogItemDto,
  RoleItemDto,
} from "./schema";

export type ListRolesInput = z.infer<typeof roleListQuerySchema>;
export type CreateRoleInput = z.infer<typeof createRoleBodySchema>;
export type UpdateRoleInput = z.infer<typeof roleIdParamSchema> &
  z.infer<typeof updateRoleBodySchema>;

function toRoleDto(
  role: schema.RoleRow,
  permissionCodes: readonly string[],
  customDeptIds: readonly number[],
  userCount: number,
): RoleItemDto {
  return {
    id: role.id,
    code: role.code,
    name: role.name,
    dataScope: role.dataScope,
    status: role.status,
    permissionCodes: permissionCodes.toSorted(),
    customDeptIds: customDeptIds.toSorted((a, b) => a - b),
    userCount,
    createdAt: role.createdAt.toISOString(),
    updatedAt: role.updatedAt.toISOString(),
  };
}

function roleAuditSnapshot({
  id,
  code,
  name,
  dataScope,
  status,
  permissionCodes,
  customDeptIds,
}: RoleItemDto) {
  return { id, code, name, dataScope, status, permissionCodes, customDeptIds };
}

export function createRoleService(db: Database, authzService: AuthzService) {
  async function hydrateRoles(
    source: DbSelectable,
    roleRows: schema.RoleRow[],
  ): Promise<RoleItemDto[]> {
    if (roleRows.length === 0) return [];
    const roleIds = roleRows.map((row) => row.id);

    const [bindingsByRole, userCountByRole] = await Promise.all([
      loadRoleBindingsByRoleId(source, roleIds),
      countUsersByRoleId(source, roleIds),
    ]);

    return roleRows.map((role) => {
      const detail = bindingsByRole.get(role.id);
      return toRoleDto(
        role,
        detail?.permissionCodes ?? [],
        detail?.customDeptIds ?? [],
        userCountByRole.get(role.id) ?? 0,
      );
    });
  }

  async function resolvePermissionIds(
    source: DbSelectable,
    codes: readonly string[],
  ): Promise<number[]> {
    const uniqueCodes = Array.from(new Set(codes));
    if (uniqueCodes.length === 0) return [];
    const rows = await source
      .select({ id: schema.sysPermissions.id, code: schema.sysPermissions.code })
      .from(schema.sysPermissions)
      .where(inArray(schema.sysPermissions.code, uniqueCodes));

    if (rows.length !== uniqueCodes.length) {
      const found = new Set(rows.map((r) => r.code));
      const missing = uniqueCodes.filter((c) => !found.has(c));
      throw DomainError.badRequest("errors.permissionCodesInvalid", {
        permissions: missing.join(", "),
      });
    }

    return rows.map((r) => r.id);
  }

  async function validateCustomDepartmentIds(
    source: DbSelectable,
    deptIds: readonly number[],
  ): Promise<number[]> {
    const uniqueIds = Array.from(new Set(deptIds));
    if (uniqueIds.length === 0) return [];
    const rows = await source
      .select({ id: schema.sysDepartments.id })
      .from(schema.sysDepartments)
      .where(inArray(schema.sysDepartments.id, uniqueIds));

    if (rows.length !== uniqueIds.length) {
      throw DomainError.badRequest("errors.customScopeDepartmentsMissing");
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

    async listOptions(actor: AuthzSnapshot) {
      const { id, name, code } = schema.sysRoles;
      const items = await db
        .select({ id, name, code })
        .from(schema.sysRoles)
        .where(governableRoleFilter(db, actor))
        .orderBy(asc(id));
      return { items };
    },

    async list(input: ListRolesInput, actor: AuthzSnapshot) {
      return db.transaction(
        async (tx) => {
          // 授权过滤、总数与绑定明细必须来自同一快照，避免并发提权后返回未通过筛选的权限。
          const whereClause = and(
            governableRoleFilter(tx, actor),
            matchesKeyword(input.keyword, schema.sysRoles.name, schema.sysRoles.code),
            input.status ? eq(schema.sysRoles.status, input.status) : undefined,
          );
          const order = input.sortOrder === "asc" ? asc : desc;

          const [total, rows] = await Promise.all([
            tx.$count(schema.sysRoles, whereClause),
            tx
              .select()
              .from(schema.sysRoles)
              .where(whereClause)
              .orderBy(order(schema.sysRoles[input.sortBy]), asc(schema.sysRoles.id))
              .limit(input.pageSize)
              .offset((input.page - 1) * input.pageSize),
          ]);

          return {
            items: await hydrateRoles(tx, rows),
            total,
            page: input.page,
            pageSize: input.pageSize,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async get(id: number | string, actor: AuthzSnapshot): Promise<RoleItemDto> {
      return db.transaction(
        async (tx) => {
          const [row] = await tx
            .select()
            .from(schema.sysRoles)
            .where(
              and(
                typeof id === "number" ? eq(schema.sysRoles.id, id) : eq(schema.sysRoles.code, id),
                governableRoleFilter(tx, actor),
              ),
            )
            .limit(1);
          if (!row) {
            throw DomainError.notFound("errors.roleNotFound");
          }
          const hydrated = await hydrateRoles(tx, [row]);
          return hydrated[0]!;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async create(input: CreateRoleInput, actor: AuthzSnapshot): Promise<RoleItemDto> {
      const normalizedCode = input.code.trim().toLowerCase();

      const uniquePermCodes = Array.from(new Set(input.permissionCodes));
      const effectiveCustomDeptIds =
        input.dataScope === DATA_SCOPES.CUSTOM ? Array.from(new Set(input.customDeptIds)) : [];

      const created = await db.transaction(async (tx) => {
        await assertRoleGovernableByActor(
          tx,
          actor,
          { code: normalizedCode, dataScope: input.dataScope },
          { permissionCodes: uniquePermCodes, customDeptIds: effectiveCustomDeptIds },
          { changingRole: true },
        );

        const [existingCode] = await tx
          .select({ id: schema.sysRoles.id })
          .from(schema.sysRoles)
          .where(eq(schema.sysRoles.code, normalizedCode))
          .limit(1);
        if (existingCode) {
          throw DomainError.conflict("errors.roleCodeExists", { code: normalizedCode });
        }

        const permissionIds = await resolvePermissionIds(tx, uniquePermCodes);
        const validDeptIds = await validateCustomDepartmentIds(tx, effectiveCustomDeptIds);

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

        await writeRoleBindings(tx, role.id, {
          mode: "create",
          permissionIds,
          customDeptIds: validDeptIds,
        });

        return toRoleDto(role, uniquePermCodes, validDeptIds, 0);
      });

      recordAuditDiff({ before: null, after: created });
      return created;
    },

    async update(input: UpdateRoleInput, actor: AuthzSnapshot): Promise<RoleItemDto> {
      const { after } = await authzService.withTransaction(
        async (tx, invalidate) => {
          const [lockedRole] = await tx
            .select()
            .from(schema.sysRoles)
            .where(eq(schema.sysRoles.id, input.id))
            .for("update")
            .limit(1);

          if (!lockedRole) {
            throw DomainError.notFound("errors.roleNotFound");
          }

          const bindings = (await loadRoleBindingsByRoleId(tx, [lockedRole.id])).get(lockedRole.id);
          const currentPermCodes = bindings?.permissionCodes ?? [];
          const currentCustomDeptIds =
            lockedRole.dataScope === DATA_SCOPES.CUSTOM ? (bindings?.customDeptIds ?? []) : [];

          const nextDataScope = input.dataScope ?? lockedRole.dataScope;
          const nextPermCodes =
            input.permissionCodes !== undefined
              ? Array.from(new Set(input.permissionCodes))
              : currentPermCodes;
          const nextCustomDeptIds =
            nextDataScope === DATA_SCOPES.CUSTOM
              ? Array.from(new Set(input.customDeptIds ?? currentCustomDeptIds))
              : [];

          const changesAuthorization =
            input.dataScope !== undefined ||
            input.permissionCodes !== undefined ||
            input.customDeptIds !== undefined;
          await assertRoleGovernableByActor(tx, actor, lockedRole, bindings, {
            changingRole: true,
            proposed: changesAuthorization
              ? {
                  dataScope: nextDataScope,
                  bindings: { permissionCodes: nextPermCodes, customDeptIds: nextCustomDeptIds },
                }
              : undefined,
          });

          const permissionIds =
            input.permissionCodes !== undefined
              ? await resolvePermissionIds(tx, nextPermCodes)
              : undefined;
          const validDeptIds =
            input.dataScope !== undefined || input.customDeptIds !== undefined
              ? await validateCustomDepartmentIds(tx, nextCustomDeptIds)
              : undefined;

          const [updated] = await tx
            .update(schema.sysRoles)
            .set({
              ...(input.name !== undefined ? { name: input.name.trim() } : {}),
              ...(input.dataScope !== undefined ? { dataScope: input.dataScope } : {}),
              ...(input.status !== undefined ? { status: input.status } : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.sysRoles.id, lockedRole.id))
            .returning();

          await writeRoleBindings(tx, lockedRole.id, {
            mode: "replace",
            permissionIds,
            customDeptIds: validDeptIds,
          });

          if (!updated) throw DomainError.notFound("errors.roleNotFound");
          const userCount = await invalidate.role(lockedRole.id);
          return {
            before: toRoleDto(lockedRole, currentPermCodes, currentCustomDeptIds, userCount),
            after: toRoleDto(updated, nextPermCodes, nextCustomDeptIds, userCount),
          };
        },
        {
          audit: ({ before, after }) => ({
            before: roleAuditSnapshot(before),
            after: roleAuditSnapshot(after),
          }),
        },
      );
      return after;
    },

    async remove(id: number, actor: AuthzSnapshot): Promise<{ deleted: true; id: number }> {
      const before = await db.transaction(async (tx) => {
        const [lockedRole] = await tx
          .select()
          .from(schema.sysRoles)
          .where(eq(schema.sysRoles.id, id))
          .for("update")
          .limit(1);

        if (!lockedRole) {
          throw DomainError.notFound("errors.roleNotFound");
        }

        const bindings = (await loadRoleBindingsByRoleId(tx, [lockedRole.id])).get(lockedRole.id);
        const currentPermCodes = bindings?.permissionCodes ?? [];
        const currentCustomDeptIds =
          lockedRole.dataScope === DATA_SCOPES.CUSTOM ? (bindings?.customDeptIds ?? []) : [];
        await assertRoleGovernableByActor(tx, actor, lockedRole, bindings, { changingRole: true });

        if (await hasUsersBoundToRole(tx, lockedRole.id)) {
          throw DomainError.conflict("errors.roleAssigned");
        }

        await tx.delete(schema.sysRoles).where(eq(schema.sysRoles.id, lockedRole.id));
        return roleAuditSnapshot(toRoleDto(lockedRole, currentPermCodes, currentCustomDeptIds, 0));
      });

      recordAuditDiff({ before, after: null });
      return { deleted: true, id };
    },
  };
}

export type RoleService = ReturnType<typeof createRoleService>;
