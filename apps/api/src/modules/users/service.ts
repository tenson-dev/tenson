import {
  assertCanGovernTargetUser,
  assertDataScopeWithinActorScope,
  assertPermissionsWithinActorScope,
  buildDataScopeFilter,
  createEncryptedSearchableField,
  type Database,
  type DbSelectable,
  type FieldCryptoKeyRing,
  isDeptInDataScope,
  schema,
  type TargetScopeAnchor,
  withDataScope,
} from "@workspace/db";
import {
  type AuthzSnapshot,
  DATA_SCOPES,
  isValidPhoneNumber,
  maskPhone,
  normalizePhoneNumber,
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { AuditDiffRecorder } from "../../middlewares/audit";
import {
  type AuthzService,
  loadRoleBindingsByRoleId,
  loadUserAuthzSnapshot,
} from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import type { SessionGovernanceService } from "../sessions/service";
import type { UserItemDto } from "./schema";

export interface ListUsersInput {
  page: number;
  pageSize: number;
  keyword?: string;
  phone?: string;
  deptId?: number;
  status?: "active" | "disabled";
  sortBy: "createdAt" | "name" | "username";
  sortOrder: "asc" | "desc";
}

export interface CreateUserInput {
  username: string;
  name: string;
  email: string;
  phone?: string | null;
  password: string;
  deptId: number;
  roleIds: number[];
}

export interface UpdateUserInput {
  id: string;
  name?: string;
  email?: string;
  phone?: string | null;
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

export interface ImpersonateUserRequest {
  targetId: string;
  headers: Headers;
  currentImpersonatedBy: string | null;
}

export interface DeleteUserRequest {
  targetId: string;
  headers: Headers;
}

const USER_SCOPE_COLS = {
  deptId: schema.user.deptId,
  createdBy: schema.user.createdBy,
};

export function createUserService(
  db: Database,
  authzService: AuthzService,
  sessionGovernance: SessionGovernanceService,
  fieldCryptoKeyRing: FieldCryptoKeyRing,
  eventHub?: RealtimeEventHub,
) {
  const phoneField = createEncryptedSearchableField({
    keyRing: fieldCryptoKeyRing,
    blindIndexContext: "user.phone",
    normalize: normalizePhoneNumber,
    validate: isValidPhoneNumber,
    invalidMessage: "请输入合法的手机号",
    createValidationError: (message) => DomainError.badRequest(message),
    mask: maskPhone,
    onMaskDecryptError: (error, meta) => {
      console.error("[users] Failed to decrypt user phone for masking", {
        ...meta,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });

  async function hydrateUsers(
    rows: Array<{
      id: string;
      username: string | null;
      name: string;
      email: string;
      phoneEncrypted: string | null;
      deptId: number | null;
      deptName: string | null;
      banned: boolean | null;
      banReason: string | null;
      createdBy: string | null;
      createdAt: Date;
      updatedAt: Date;
    }>,
    source: DbSelectable = db,
  ): Promise<UserItemDto[]> {
    if (rows.length === 0) return [];
    const userIds = rows.map((row) => row.id);

    const roleRows = await source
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
        phoneMasked: phoneField.maskFromCiphertext(row.phoneEncrypted, { userId: row.id }),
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

  async function findRawUserById(id: string, source: DbSelectable = db) {
    const rows = await source
      .select({
        id: schema.user.id,
        username: schema.user.username,
        name: schema.user.name,
        email: schema.user.email,
        phoneEncrypted: schema.user.phoneEncrypted,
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

  async function findScopedRawUserById(
    targetId: string,
    actor: AuthzSnapshot,
    source: DbSelectable = db,
  ) {
    const existing = await findRawUserById(targetId, source);
    if (!existing) {
      throw DomainError.notFound("用户不存在");
    }

    const scopeFilter = buildDataScopeFilter(USER_SCOPE_COLS, actor);
    if (scopeFilter) {
      const visible = await source
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(and(eq(schema.user.id, targetId), scopeFilter))
        .limit(1);
      if (visible.length === 0) {
        throw DomainError.forbidden("目标用户超出您的数据范围");
      }
    }

    return existing;
  }

  async function assertTargetUserInScope(
    targetId: string,
    actor: AuthzSnapshot,
    source: DbSelectable = db,
  ): Promise<UserItemDto> {
    const existing = await findScopedRawUserById(targetId, actor, source);
    const hydrated = await hydrateUsers([existing], source);
    return hydrated[0]!;
  }

  async function assertTargetUserGovernable(
    targetId: string,
    actor: AuthzSnapshot,
    options: { isImpersonation?: boolean; source?: DbSelectable } = {},
  ): Promise<UserItemDto> {
    const source = options.source ?? db;
    const target = await assertTargetUserInScope(targetId, actor, source);
    const targetSnapshot = await loadUserAuthzSnapshot(source, targetId);
    await assertCanGovernTargetUser(source, actor, targetSnapshot, {
      isImpersonation: options.isImpersonation,
    });
    return target;
  }

  async function validateAssignableRoles(
    source: DbSelectable,
    roleIds: readonly number[],
    actor: AuthzSnapshot,
    anchor: TargetScopeAnchor,
  ): Promise<number[]> {
    const uniqueRoleIds = Array.from(new Set(roleIds));
    if (uniqueRoleIds.length === 0) return [];

    const roles = await source
      .select()
      .from(schema.sysRoles)
      .where(inArray(schema.sysRoles.id, uniqueRoleIds));

    if (roles.length !== uniqueRoleIds.length) {
      throw DomainError.badRequest("包含不存在的角色");
    }

    if (actor.isSuperAdmin) {
      return uniqueRoleIds;
    }

    const bindingsByRole = await loadRoleBindingsByRoleId(source, uniqueRoleIds);

    for (const role of roles) {
      if (role.code === SUPER_ADMIN_ROLE_CODE) {
        throw DomainError.forbidden("非超级管理员不能分配 super_admin 角色");
      }
      const detail = bindingsByRole.get(role.id);
      const rolePerms = detail?.permissionCodes ?? [];
      const roleCustomDepts =
        role.dataScope === DATA_SCOPES.CUSTOM ? (detail?.customDeptIds ?? []) : [];
      assertPermissionsWithinActorScope(actor, rolePerms);
      await assertDataScopeWithinActorScope(source, actor, role.dataScope, roleCustomDepts, anchor);
    }

    return uniqueRoleIds;
  }

  async function ensureDepartmentExistsAndWritable(
    source: DbSelectable,
    deptId: number,
    actor: AuthzSnapshot,
  ): Promise<{ id: number; path: string }> {
    const [dept] = await source
      .select({
        id: schema.sysDepartments.id,
        path: schema.sysDepartments.path,
        status: schema.sysDepartments.status,
      })
      .from(schema.sysDepartments)
      .where(eq(schema.sysDepartments.id, deptId))
      .limit(1);
    if (!dept) {
      throw DomainError.badRequest("归属部门不存在");
    }
    if (dept.status === "disabled") {
      throw DomainError.badRequest("不能将用户分配到已停用的部门");
    }

    const allowed = await isDeptInDataScope(source, actor, deptId, { allowOwnDeptForSelf: true });
    if (!allowed) {
      throw DomainError.forbidden("目标部门超出您的数据范围");
    }

    return { id: dept.id, path: dept.path };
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

      if (input.phone && input.phone.trim().length > 0) {
        const phoneHash = phoneField.blindIndex(input.phone);
        if (!phoneHash) {
          return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
        }
        conditions.push(eq(schema.user.phoneHash, phoneHash));
      }

      if (input.keyword && input.keyword.trim().length > 0) {
        const trimmedKeyword = input.keyword.trim();
        const pattern = `%${trimmedKeyword}%`;
        const keywordBranches: SQL[] = [
          ilike(schema.user.username, pattern),
          ilike(schema.user.name, pattern),
          ilike(schema.user.email, pattern),
        ];
        const keywordPhoneHash = phoneField.blindIndex(trimmedKeyword);
        if (keywordPhoneHash) {
          keywordBranches.push(eq(schema.user.phoneHash, keywordPhoneHash));
        }
        const keywordCond = or(...keywordBranches);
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
            phoneEncrypted: schema.user.phoneEncrypted,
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

    async revealPhone(
      id: string,
      actor: AuthzSnapshot,
    ): Promise<{ id: string; phone: string | null; phoneMasked: string | null }> {
      const raw = await findScopedRawUserById(id, actor);
      const phone = phoneField.unseal(raw.phoneEncrypted);
      return {
        id: raw.id,
        phone,
        phoneMasked: phoneField.mask(phone),
      };
    },

    async create(input: CreateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      const normalizedUsername = input.username.trim().toLowerCase();
      const normalizedEmail = input.email.trim().toLowerCase();
      const sealedPhone = phoneField.seal(input.phone);

      const dept = await ensureDepartmentExistsAndWritable(db, input.deptId, actor);
      const validRoleIds = await validateAssignableRoles(db, input.roleIds, actor, {
        targetDeptId: dept.id,
        targetDeptPath: dept.path,
        targetUserId: "__new__",
      });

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

      const created = await sessionGovernance.createUser({
        email: normalizedEmail,
        password: input.password,
        name: input.name.trim(),
        username: normalizedUsername,
        deptId: input.deptId,
        createdBy: actor.userId,
      });

      try {
        if (sealedPhone.encrypted !== null) {
          await db
            .update(schema.user)
            .set({
              phoneEncrypted: sealedPhone.encrypted,
              phoneHash: sealedPhone.hash,
              updatedAt: new Date(),
            })
            .where(eq(schema.user.id, created.user.id));
        }

        if (validRoleIds.length > 0) {
          await db.insert(schema.sysUserRoles).values(
            validRoleIds.map((roleId) => ({
              userId: created.user.id,
              roleId,
            })),
          );
        }
      } catch (error) {
        // Compensate if post-createUser phone/role persistence fails so no partial User remains.
        await db.delete(schema.user).where(eq(schema.user.id, created.user.id));
        throw error;
      }

      return this.getById(created.user.id, actor);
    },

    async update(
      input: UpdateUserInput,
      actor: AuthzSnapshot,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<UserItemDto> {
      const normalizedEmail = input.email?.trim().toLowerCase();
      let beforeSnapshot: UserItemDto | null = null;

      await authzService.withTransaction(async (tx, invalidate) => {
        const [lockedUser] = await tx
          .select({
            id: schema.user.id,
            email: schema.user.email,
            deptId: schema.user.deptId,
          })
          .from(schema.user)
          .where(eq(schema.user.id, input.id))
          .for("update")
          .limit(1);

        if (!lockedUser) {
          throw DomainError.notFound("用户不存在");
        }

        const target = await assertTargetUserGovernable(input.id, actor, { source: tx });
        beforeSnapshot = target;

        let effectiveDeptId = lockedUser.deptId;
        let effectiveDeptPath: string | null = null;

        if (input.deptId !== undefined && input.deptId !== lockedUser.deptId) {
          const nextDept = await ensureDepartmentExistsAndWritable(tx, input.deptId, actor);
          effectiveDeptId = nextDept.id;
          effectiveDeptPath = nextDept.path;
        } else if (lockedUser.deptId !== null) {
          const [currentDept] = await tx
            .select({ path: schema.sysDepartments.path })
            .from(schema.sysDepartments)
            .where(eq(schema.sysDepartments.id, lockedUser.deptId))
            .limit(1);
          effectiveDeptPath = currentDept?.path ?? null;
        }

        const rolesToValidate =
          input.roleIds !== undefined
            ? input.roleIds
            : input.deptId !== undefined && input.deptId !== lockedUser.deptId
              ? target.roleIds
              : null;

        let validRoleIds: number[] | null = null;
        if (rolesToValidate !== null) {
          const validated = await validateAssignableRoles(tx, rolesToValidate, actor, {
            targetDeptId: effectiveDeptId,
            targetDeptPath: effectiveDeptPath,
            targetUserId: target.id,
          });
          if (input.roleIds !== undefined) {
            validRoleIds = validated;
          }
        }

        if (normalizedEmail && normalizedEmail !== lockedUser.email) {
          const [dupEmail] = await tx
            .select({ id: schema.user.id })
            .from(schema.user)
            .where(eq(schema.user.email, normalizedEmail))
            .limit(1);
          if (dupEmail && dupEmail.id !== target.id) {
            throw DomainError.conflict(`邮箱「${normalizedEmail}」已被其他用户使用`);
          }
        }

        const sealedPhonePatch = input.phone !== undefined ? phoneField.seal(input.phone) : null;

        if (
          input.name !== undefined ||
          normalizedEmail !== undefined ||
          input.deptId !== undefined ||
          sealedPhonePatch !== null
        ) {
          const updatedRows = await tx
            .update(schema.user)
            .set({
              ...(input.name !== undefined ? { name: input.name.trim() } : {}),
              ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
              ...(input.deptId !== undefined ? { deptId: input.deptId } : {}),
              ...(sealedPhonePatch !== null
                ? {
                    phoneEncrypted: sealedPhonePatch.encrypted,
                    phoneHash: sealedPhonePatch.hash,
                  }
                : {}),
              updatedAt: new Date(),
            })
            .where(withDataScope(USER_SCOPE_COLS, actor, eq(schema.user.id, target.id)))
            .returning({ id: schema.user.id });

          if (updatedRows.length === 0) {
            throw DomainError.forbidden("目标用户超出您的数据范围");
          }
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

        invalidate.user(target.id);
      });

      const updated = await this.getById(input.id, actor);
      onAuditDiff?.({ before: beforeSnapshot, after: updated });
      return updated;
    },

    async updateStatus(
      input: UpdateUserStatusInput,
      actor: AuthzSnapshot,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<UserItemDto> {
      if (input.id === actor.userId && input.banned) {
        throw DomainError.badRequest("不能停用当前登录的自己");
      }

      const target = await assertTargetUserGovernable(input.id, actor);

      if (input.banned) {
        const banReason = input.banReason || "管理员停用";
        const activeImpersonations = await db
          .select({ id: schema.session.id })
          .from(schema.session)
          .where(
            and(
              eq(schema.session.impersonatedBy, target.id),
              gt(schema.session.expiresAt, new Date()),
            ),
          );
        await sessionGovernance.banUser({
          headers: input.headers,
          userId: target.id,
          banReason,
        });
        const revokedAt = new Date().toISOString();
        const message = `您的用户已被管理员停用（${banReason}），当前会话已强制下线`;
        await Promise.all([
          eventHub?.publishToUser(target.id, {
            type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
            payload: {
              reason: SESSION_REVOKE_REASONS.USER_BANNED,
              message,
              userId: target.id,
              revokedAt,
            },
          }),
          ...activeImpersonations.map((sess) =>
            eventHub?.publishToSession(sess.id, {
              type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
              payload: {
                reason: SESSION_REVOKE_REASONS.USER_BANNED,
                message,
                sessionId: sess.id,
                userId: target.id,
                revokedAt,
              },
            }),
          ),
        ]);
      } else {
        await sessionGovernance.unbanUser({
          headers: input.headers,
          userId: target.id,
        });
      }

      await authzService.invalidateUser(target.id);
      const updated = await this.getById(target.id, actor);
      onAuditDiff?.({ before: target, after: updated });
      return updated;
    },

    async resetPassword(
      input: ResetPasswordInput,
      actor: AuthzSnapshot,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ success: true }> {
      const target = await assertTargetUserGovernable(input.id, actor);

      await sessionGovernance.setUserPassword({
        headers: input.headers,
        userId: target.id,
        newPassword: input.newPassword,
      });

      onAuditDiff?.({
        before: { id: target.id, username: target.username },
        after: { id: target.id, username: target.username, passwordReset: true },
      });
      return { success: true };
    },

    async impersonate(input: ImpersonateUserRequest, actor: AuthzSnapshot) {
      if (input.currentImpersonatedBy !== null) {
        throw DomainError.forbidden("当前已处于模拟登录状态，请先退出模拟登录再切换目标用户");
      }
      if (input.targetId === actor.userId) {
        throw DomainError.badRequest("不能模拟登录当前自己");
      }
      const target = await assertTargetUserGovernable(input.targetId, actor, {
        isImpersonation: true,
      });
      if (target.banned) {
        throw DomainError.conflict("无法模拟登录已停用的用户");
      }

      return sessionGovernance.impersonateUser({
        headers: input.headers,
        userId: target.id,
      });
    },

    async remove(
      input: DeleteUserRequest,
      actor: AuthzSnapshot,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ deleted: true; id: string }> {
      if (input.targetId === actor.userId) {
        throw DomainError.badRequest("不能删除当前登录的自己");
      }

      const target = await assertTargetUserGovernable(input.targetId, actor);

      const activeImpersonations = await db
        .select({ id: schema.session.id })
        .from(schema.session)
        .where(
          and(
            eq(schema.session.impersonatedBy, target.id),
            gt(schema.session.expiresAt, new Date()),
          ),
        );

      // Purge active Better Auth Sessions (including Redis secondary storage and operator impersonations) first.
      await sessionGovernance.revokeUserSessions({
        headers: input.headers,
        userId: target.id,
      });

      await authzService.withTransaction(async (tx, invalidate) => {
        const [lockedUser] = await tx
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(eq(schema.user.id, target.id))
          .for("update")
          .limit(1);

        if (!lockedUser) {
          throw DomainError.notFound("用户不存在");
        }

        await assertTargetUserGovernable(target.id, actor, { source: tx });

        await tx.delete(schema.sysUserRoles).where(eq(schema.sysUserRoles.userId, target.id));

        const deletedRows = await tx
          .delete(schema.user)
          .where(withDataScope(USER_SCOPE_COLS, actor, eq(schema.user.id, target.id)))
          .returning({ id: schema.user.id });

        if (deletedRows.length === 0) {
          throw DomainError.forbidden("目标用户超出您的数据范围");
        }

        invalidate.user(target.id);
      });

      const revokedAt = new Date().toISOString();
      const deleteMsg = "您的用户已被管理员删除，当前会话已强制下线";
      await Promise.all([
        eventHub?.publishToUser(target.id, {
          type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
          payload: {
            reason: SESSION_REVOKE_REASONS.USER_DELETED,
            message: deleteMsg,
            userId: target.id,
            revokedAt,
          },
        }),
        ...activeImpersonations.map((sess) =>
          eventHub?.publishToSession(sess.id, {
            type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
            payload: {
              reason: SESSION_REVOKE_REASONS.USER_DELETED,
              message: deleteMsg,
              sessionId: sess.id,
              userId: target.id,
              revokedAt,
            },
          }),
        ),
      ]);
      onAuditDiff?.({ before: target, after: null });
      return { deleted: true, id: target.id };
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
