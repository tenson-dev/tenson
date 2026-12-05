import type { AuthInstance } from "@workspace/auth/server";
import {
  assertCanMutateTargetUser,
  assertDataScopeWithinActorScope,
  assertPermissionsWithinActorScope,
  buildDataScopeFilter,
  type Database,
  isDeptInDataScope,
  schema,
} from "@workspace/db";
import { type AuthzSnapshot, DATA_SCOPES, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Pool } from "pg";

import { DomainError } from "../../lib/errors";
import type { AuthzService } from "../authz/service";
import { createSessionGovernanceService } from "../sessions/service";
import type { UserItemDto } from "./schema";

export interface ListUsersInput {
  page: number;
  pageSize: number;
  keyword?: string;
  deptId?: number;
  status?: "active" | "disabled";
  sortBy: "createdAt" | "name" | "username";
  sortOrder: "asc" | "desc";
}

export interface CreateUserInput {
  username: string;
  name: string;
  email: string;
  password: string;
  deptId: number;
  roleIds: number[];
}

export interface UpdateUserInput {
  id: string;
  name?: string;
  email?: string;
  deptId?: number;
  roleIds?: number[];
}

export interface UpdateUserStatusInput {
  id: string;
  banned: boolean;
  banReason?: string;
  headers: Headers;
}

export interface ResetPasswordInput {
  id: string;
  newPassword: string;
  headers: Headers;
}

const USER_SCOPE_COLS = {
  deptId: schema.user.deptId,
  createdBy: schema.user.createdBy,
};

export function createUserService(
  db: Database,
  pool: Pool,
  auth: AuthInstance,
  authzService: AuthzService,
) {
  const sessionGovernance = createSessionGovernanceService(auth, pool);

  async function hydrateUsers(
    rows: Array<{
      id: string;
      username: string | null;
      name: string;
      email: string;
      deptId: number | null;
      deptName: string | null;
      banned: boolean | null;
      banReason: string | null;
      createdBy: string | null;
      createdAt: Date;
      updatedAt: Date;
    }>,
  ): Promise<UserItemDto[]> {
    if (rows.length === 0) return [];
    const userIds = rows.map((row) => row.id);

    const roleRows = await db
      .select({
        userId: schema.sysUserRoles.userId,
        roleId: schema.sysRoles.id,
        roleCode: schema.sysRoles.code,
        roleName: schema.sysRoles.name,
      })
      .from(schema.sysUserRoles)
      .innerJoin(schema.sysRoles, eq(schema.sysUserRoles.roleId, schema.sysRoles.id))
      .where(inArray(schema.sysUserRoles.userId, userIds));

    const rolesByUser = new Map<string, Array<{ id: number; code: string; name: string }>>();
    for (const row of roleRows) {
      const list = rolesByUser.get(row.userId);
      const entry = { id: row.roleId, code: row.roleCode, name: row.roleName };
      if (list) list.push(entry);
      else rolesByUser.set(row.userId, [entry]);
    }

    return rows.map((row) => {
      const assignedRoles = rolesByUser.get(row.id) ?? [];
      return {
        id: row.id,
        username: row.username,
        name: row.name,
        email: row.email,
        deptId: row.deptId,
        deptName: row.deptName,
        banned: Boolean(row.banned),
        banReason: row.banReason,
        isSuperAdmin: assignedRoles.some((r) => r.code === SUPER_ADMIN_ROLE_CODE),
        roleIds: assignedRoles.map((r) => r.id).sort((a, b) => a - b),
        roleNames: assignedRoles.map((r) => r.name),
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  async function findRawUserById(id: string) {
    const rows = await db
      .select({
        id: schema.user.id,
        username: schema.user.username,
        name: schema.user.name,
        email: schema.user.email,
        deptId: schema.user.deptId,
        deptName: schema.sysDepartments.name,
        banned: schema.user.banned,
        banReason: schema.user.banReason,
        createdBy: schema.user.createdBy,
        createdAt: schema.user.createdAt,
        updatedAt: schema.user.updatedAt,
      })
      .from(schema.user)
      .leftJoin(schema.sysDepartments, eq(schema.user.deptId, schema.sysDepartments.id))
      .where(eq(schema.user.id, id))
      .limit(1);
    return rows[0] ?? null;
  }

  async function assertTargetUserInScope(
    targetId: string,
    actor: AuthzSnapshot,
  ): Promise<UserItemDto> {
    const existing = await findRawUserById(targetId);
    if (!existing) {
      throw DomainError.notFound("用户不存在");
    }

    const scopeFilter = buildDataScopeFilter(USER_SCOPE_COLS, actor);
    if (scopeFilter) {
      const visible = await db
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(and(eq(schema.user.id, targetId), scopeFilter))
        .limit(1);
      if (visible.length === 0) {
        throw DomainError.forbidden("目标用户超出您的数据范围");
      }
    }

    const hydrated = await hydrateUsers([existing]);
    return hydrated[0]!;
  }

  async function validateAssignableRoles(
    roleIds: readonly number[],
    actor: AuthzSnapshot,
  ): Promise<number[]> {
    const uniqueRoleIds = Array.from(new Set(roleIds));
    if (uniqueRoleIds.length === 0) return [];

    const roles = await db
      .select()
      .from(schema.sysRoles)
      .where(inArray(schema.sysRoles.id, uniqueRoleIds));

    if (roles.length !== uniqueRoleIds.length) {
      throw DomainError.badRequest("包含不存在的角色");
    }

    if (actor.isSuperAdmin) {
      return uniqueRoleIds;
    }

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
        .where(inArray(schema.sysRolePermissions.roleId, uniqueRoleIds)),
      db
        .select({
          roleId: schema.sysRoleDepartments.roleId,
          deptId: schema.sysRoleDepartments.deptId,
        })
        .from(schema.sysRoleDepartments)
        .where(inArray(schema.sysRoleDepartments.roleId, uniqueRoleIds)),
    ]);

    for (const role of roles) {
      if (role.code === SUPER_ADMIN_ROLE_CODE) {
        throw DomainError.forbidden("非超级管理员不能分配 super_admin 角色");
      }
      const rolePerms = permRows.filter((p) => p.roleId === role.id).map((p) => p.code);
      const roleCustomDepts =
        role.dataScope === DATA_SCOPES.CUSTOM
          ? deptRows.filter((d) => d.roleId === role.id).map((d) => d.deptId)
          : [];
      assertPermissionsWithinActorScope(actor, rolePerms);
      await assertDataScopeWithinActorScope(db, actor, role.dataScope, roleCustomDepts);
    }

    return uniqueRoleIds;
  }

  async function ensureDepartmentExistsAndWritable(deptId: number, actor: AuthzSnapshot) {
    const [dept] = await db
      .select({ id: schema.sysDepartments.id })
      .from(schema.sysDepartments)
      .where(eq(schema.sysDepartments.id, deptId))
      .limit(1);
    if (!dept) {
      throw DomainError.badRequest("归属部门不存在");
    }

    const allowed = await isDeptInDataScope(db, actor, deptId, { allowOwnDeptForSelf: true });
    if (!allowed) {
      throw DomainError.forbidden("目标部门超出您的数据范围");
    }
  }

  return {
    async list(input: ListUsersInput, actor: AuthzSnapshot) {
      const conditions: SQL[] = [];

      const scopeFilter = buildDataScopeFilter(USER_SCOPE_COLS, actor);
      if (scopeFilter) {
        conditions.push(scopeFilter);
      }

      if (input.deptId !== undefined) {
        const [dept] = await db
          .select({ path: schema.sysDepartments.path })
          .from(schema.sysDepartments)
          .where(eq(schema.sysDepartments.id, input.deptId))
          .limit(1);
        if (!dept) {
          return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
        }
        conditions.push(
          sql`${schema.user.deptId} IN (SELECT ${schema.sysDepartments.id} FROM ${schema.sysDepartments} WHERE ${schema.sysDepartments.path} <@ ${dept.path}::ltree)`,
        );
      }

      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = `%${input.keyword.trim()}%`;
        const keywordCond = or(
          ilike(schema.user.username, pattern),
          ilike(schema.user.name, pattern),
          ilike(schema.user.email, pattern),
        );
        if (keywordCond) {
          conditions.push(keywordCond);
        }
      }

      if (input.status === "disabled") {
        conditions.push(eq(schema.user.banned, true));
      } else if (input.status === "active") {
        const activeCond = or(eq(schema.user.banned, false), isNull(schema.user.banned));
        if (activeCond) {
          conditions.push(activeCond);
        }
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumn =
        input.sortBy === "name"
          ? schema.user.name
          : input.sortBy === "username"
            ? schema.user.username
            : schema.user.createdAt;
      const orderExpr = input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.user).where(whereClause),
        db
          .select({
            id: schema.user.id,
            username: schema.user.username,
            name: schema.user.name,
            email: schema.user.email,
            deptId: schema.user.deptId,
            deptName: schema.sysDepartments.name,
            banned: schema.user.banned,
            banReason: schema.user.banReason,
            createdBy: schema.user.createdBy,
            createdAt: schema.user.createdAt,
            updatedAt: schema.user.updatedAt,
          })
          .from(schema.user)
          .leftJoin(schema.sysDepartments, eq(schema.user.deptId, schema.sysDepartments.id))
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.user.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: await hydrateUsers(rows),
        total: Number(totalResult[0]?.total ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async getById(id: string, actor: AuthzSnapshot): Promise<UserItemDto> {
      return assertTargetUserInScope(id, actor);
    },

    async create(input: CreateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      const normalizedUsername = input.username.trim().toLowerCase();
      const normalizedEmail = input.email.trim().toLowerCase();

      await ensureDepartmentExistsAndWritable(input.deptId, actor);
      const validRoleIds = await validateAssignableRoles(input.roleIds, actor);

      const [duplicate] = await db
        .select({ id: schema.user.id, username: schema.user.username, email: schema.user.email })
        .from(schema.user)
        .where(
          or(eq(schema.user.username, normalizedUsername), eq(schema.user.email, normalizedEmail)),
        )
        .limit(1);
      if (duplicate) {
        if (duplicate.username === normalizedUsername) {
          throw DomainError.conflict(`用户名「${normalizedUsername}」已被占用`);
        }
        throw DomainError.conflict(`邮箱「${normalizedEmail}」已被占用`);
      }

      const created = await auth.api.createUser({
        body: {
          email: normalizedEmail,
          password: input.password,
          name: input.name.trim(),
          role: "user",
          data: {
            username: normalizedUsername,
            deptId: input.deptId,
            createdBy: actor.userId,
          },
        },
      });

      if (validRoleIds.length > 0) {
        await db.insert(schema.sysUserRoles).values(
          validRoleIds.map((roleId) => ({
            userId: created.user.id,
            roleId,
          })),
        );
      }

      return this.getById(created.user.id, actor);
    },

    async update(input: UpdateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      const target = await assertTargetUserInScope(input.id, actor);
      assertCanMutateTargetUser(actor, target.isSuperAdmin);

      if (input.deptId !== undefined && input.deptId !== target.deptId) {
        await ensureDepartmentExistsAndWritable(input.deptId, actor);
      }

      let validRoleIds: number[] | null = null;
      if (input.roleIds !== undefined) {
        validRoleIds = await validateAssignableRoles(input.roleIds, actor);
      }

      const normalizedEmail = input.email?.trim().toLowerCase();
      if (normalizedEmail && normalizedEmail !== target.email) {
        const [dupEmail] = await db
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(eq(schema.user.email, normalizedEmail))
          .limit(1);
        if (dupEmail && dupEmail.id !== target.id) {
          throw DomainError.conflict(`邮箱「${normalizedEmail}」已被其他用户使用`);
        }
      }

      await db.transaction(async (tx) => {
        if (
          input.name !== undefined ||
          normalizedEmail !== undefined ||
          input.deptId !== undefined
        ) {
          await tx
            .update(schema.user)
            .set({
              ...(input.name !== undefined ? { name: input.name.trim() } : {}),
              ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
              ...(input.deptId !== undefined ? { deptId: input.deptId } : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.user.id, target.id));
        }

        if (validRoleIds !== null) {
          await tx.delete(schema.sysUserRoles).where(eq(schema.sysUserRoles.userId, target.id));
          if (validRoleIds.length > 0) {
            await tx.insert(schema.sysUserRoles).values(
              validRoleIds.map((roleId) => ({
                userId: target.id,
                roleId,
              })),
            );
          }
        }
      });

      await authzService.invalidateUser(target.id);
      return this.getById(target.id, actor);
    },

    async updateStatus(input: UpdateUserStatusInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      if (input.id === actor.userId && input.banned) {
        throw DomainError.badRequest("不能停用当前登录的自己");
      }

      const target = await assertTargetUserInScope(input.id, actor);
      assertCanMutateTargetUser(actor, target.isSuperAdmin);

      if (input.banned) {
        await sessionGovernance.banUser({
          headers: input.headers,
          userId: target.id,
          banReason: input.banReason || "管理员停用",
        });
      } else {
        await sessionGovernance.unbanUser({
          headers: input.headers,
          userId: target.id,
        });
      }

      await authzService.invalidateUser(target.id);
      return this.getById(target.id, actor);
    },

    async resetPassword(
      input: ResetPasswordInput,
      actor: AuthzSnapshot,
    ): Promise<{ success: true }> {
      const target = await assertTargetUserInScope(input.id, actor);
      assertCanMutateTargetUser(actor, target.isSuperAdmin);

      await auth.api.setUserPassword({
        headers: input.headers,
        body: {
          userId: target.id,
          newPassword: input.newPassword,
        },
      });

      return { success: true };
    },

    async impersonate(targetId: string, headers: Headers, actor: AuthzSnapshot) {
      if (targetId === actor.userId) {
        throw DomainError.badRequest("不能模拟登录当前自己");
      }
      const target = await assertTargetUserInScope(targetId, actor);
      assertCanMutateTargetUser(actor, target.isSuperAdmin, { isImpersonation: true });
      if (target.banned) {
        throw DomainError.conflict("无法模拟登录已停用的用户");
      }

      return sessionGovernance.impersonateUser({
        headers,
        userId: target.id,
      });
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
