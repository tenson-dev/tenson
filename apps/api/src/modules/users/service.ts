import { randomUUID } from "node:crypto";

import {
  type Database,
  type DbSelectable,
  type FieldCryptoKeyRing,
  isDeptInDataScope,
  schema,
  USER_DATA_SCOPE_COLS,
  withDataScope,
} from "@workspace/db";
import {
  type AuthzSnapshot,
  createInitialPasswordSchema,
  SESSION_REVOKE_REASONS,
} from "@workspace/shared";
import { eq, inArray, or } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import {
  assertRoleGovernableByActor,
  type AuthzService,
  loadAssignedRoles,
  loadRoleBindingsByRoleId,
  loadUserRecord,
  type TargetScopeAnchor,
  verifyTargetUserGovernable,
} from "../authz/service";
import { prepareUserInsert } from "../sessions/credentials";
import { validatePasswordForWrite } from "../sessions/password-policy";
import type { SessionGovernanceService } from "../sessions/service";
import type { SettingsReader } from "../settings/reader";
import { createUserQueryRepo, type ListUsersInput, type UserFilterInput } from "./query";
import type { UserItemDto } from "./schema";

export type { ListUsersInput, UserFilterInput };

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
}

export interface ResetPasswordInput {
  id: string;
  newPassword: string;
}

export interface ImpersonateUserRequest {
  targetId: string;
  actorSession: { userId: string; sessionId: string; impersonatedBy: string | null };
  ipAddress: string | null;
  userAgent: string | null;
}

export interface DeleteUserRequest {
  targetId: string;
}

export function createUserService(
  db: Database,
  authzService: AuthzService,
  sessionGovernance: SessionGovernanceService,
  fieldCryptoKeyRing: FieldCryptoKeyRing,
  settings: SettingsReader,
) {
  const userQuery = createUserQueryRepo(db, fieldCryptoKeyRing);
  const { phoneField, toUserDto } = userQuery;

  async function validateAssignableRoles(
    source: DbSelectable,
    roleIds: readonly number[],
    actor: AuthzSnapshot,
    anchor: TargetScopeAnchor,
  ): Promise<schema.RoleRow[]> {
    const uniqueRoleIds = Array.from(new Set(roleIds));
    if (uniqueRoleIds.length === 0) return [];

    const roles = await source
      .select()
      .from(schema.sysRoles)
      .where(inArray(schema.sysRoles.id, uniqueRoleIds));

    if (roles.length !== uniqueRoleIds.length) {
      throw DomainError.badRequest("errors.rolesMissing");
    }

    if (actor.isSuperAdmin) return roles;

    const bindingsByRole = await loadRoleBindingsByRoleId(source, uniqueRoleIds);

    for (const role of roles) {
      await assertRoleGovernableByActor(source, actor, role, bindingsByRole.get(role.id), {
        anchor,
      });
    }

    return roles;
  }

  async function ensureDepartmentExistsAndWritable(
    source: DbSelectable,
    deptId: number,
    actor: AuthzSnapshot,
  ): Promise<{ id: number; name: string; path: string }> {
    const [dept] = await source
      .select({
        id: schema.sysDepartments.id,
        name: schema.sysDepartments.name,
        path: schema.sysDepartments.path,
        status: schema.sysDepartments.status,
      })
      .from(schema.sysDepartments)
      .where(eq(schema.sysDepartments.id, deptId))
      .limit(1);
    if (!dept) {
      throw DomainError.badRequest("errors.assignedDepartmentNotFound");
    }
    if (dept.status === "disabled") {
      throw DomainError.badRequest("errors.assignDisabledDepartment");
    }

    const allowed = await isDeptInDataScope(source, actor, deptId, { allowOwnDeptForSelf: true });
    if (!allowed) {
      throw DomainError.forbidden("errors.departmentOutsideDataScope");
    }

    return dept;
  }

  return {
    list: (input: ListUsersInput, actor: AuthzSnapshot) => userQuery.list(input, actor),
    countForExport: (input: UserFilterInput, actor: AuthzSnapshot) =>
      userQuery.countForExport(input, actor),
    iterateExportBatches: (
      input: UserFilterInput,
      actor: AuthzSnapshot,
      options?: { batchSize?: number },
    ) => userQuery.iterateExportBatches(input, actor, options),

    async getById(id: string, actor: AuthzSnapshot): Promise<UserItemDto> {
      const user = await loadUserRecord(db, id, { actor });
      return toUserDto(user, await loadAssignedRoles(db, [id]));
    },

    async revealPhone(
      id: string,
      actor: AuthzSnapshot,
    ): Promise<{ id: string; phone: string | null; phoneMasked: string | null }> {
      const raw = await loadUserRecord(db, id, { actor });
      const phone = phoneField.unseal(raw.phoneEncrypted);
      return {
        id: raw.id,
        phone,
        phoneMasked: phoneField.mask(phone),
      };
    },

    async create(input: CreateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      await validatePasswordForWrite(settings, input.password, createInitialPasswordSchema);
      const normalizedUsername = input.username.trim().toLowerCase();
      const normalizedEmail = input.email.trim().toLowerCase();
      const sealedPhone = phoneField.seal(input.phone);

      const userId = randomUUID();
      const userInsert = await prepareUserInsert({
        id: userId,
        username: normalizedUsername,
        email: normalizedEmail,
        name: input.name.trim(),
        password: input.password,
        deptId: input.deptId,
        createdBy: actor.userId,
        phoneEncrypted: sealedPhone.encrypted,
        phoneHash: sealedPhone.hash,
      });

      return authzService.withTransaction(
        async (tx, invalidate) => {
          const dept = await ensureDepartmentExistsAndWritable(tx, input.deptId, actor);
          const roles = await validateAssignableRoles(tx, input.roleIds, actor, {
            targetDeptId: dept.id,
            targetDeptPath: dept.path,
            targetUserId: "__new__",
          });

          const [created] = await tx
            .insert(schema.sysUsers)
            .values(userInsert)
            .onConflictDoNothing()
            .returning();
          if (!created) {
            const conflicts = await tx
              .select({ username: schema.sysUsers.username, email: schema.sysUsers.email })
              .from(schema.sysUsers)
              .where(
                or(
                  eq(schema.sysUsers.username, normalizedUsername),
                  eq(schema.sysUsers.email, normalizedEmail),
                ),
              );
            if (conflicts.some(({ username }) => username === normalizedUsername)) {
              throw DomainError.conflict("errors.usernameTaken", { username: normalizedUsername });
            }
            if (conflicts.some(({ email }) => email === normalizedEmail)) {
              throw DomainError.conflict("errors.emailTaken", { email: normalizedEmail });
            }
            throw DomainError.conflict("errors.duplicateResource");
          }

          if (roles.length > 0) {
            await tx
              .insert(schema.sysUserRoles)
              .values(roles.map((role) => ({ userId, roleId: role.id })));
          }
          invalidate.user(userId);
          return toUserDto({ ...created, deptName: dept.name }, roles);
        },
        { audit: (createdDto) => ({ before: null, after: createdDto }), statusCode: 201 },
      );
    },

    async update(input: UpdateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      const normalizedEmail = input.email?.trim().toLowerCase();
      const sealedPhone = input.phone === undefined ? undefined : phoneField.seal(input.phone);
      const { after } = await authzService.withTransaction(
        async (tx, invalidate) => {
          const target = await verifyTargetUserGovernable(tx, input.id, actor, { lock: true });
          const before = toUserDto(target, target.roles);
          const department =
            input.deptId !== undefined && input.deptId !== target.deptId
              ? await ensureDepartmentExistsAndWritable(tx, input.deptId, actor)
              : { id: target.deptId, path: target.deptPath, name: target.deptName };

          const roleIds =
            input.roleIds ?? (department.id !== target.deptId ? before.roleIds : undefined);
          const roles =
            roleIds === undefined
              ? target.roles
              : await validateAssignableRoles(tx, roleIds, actor, {
                  targetDeptId: department.id,
                  targetDeptPath: department.path,
                  targetUserId: target.id,
                });

          if (normalizedEmail && normalizedEmail !== target.email) {
            const [duplicate] = await tx
              .select({ id: schema.sysUsers.id })
              .from(schema.sysUsers)
              .where(eq(schema.sysUsers.email, normalizedEmail));
            if (duplicate) {
              throw DomainError.conflict("errors.emailTakenByAnother", { email: normalizedEmail });
            }
          }

          let user = target;
          if (
            input.name !== undefined ||
            normalizedEmail !== undefined ||
            input.deptId !== undefined ||
            sealedPhone !== undefined
          ) {
            const [updated] = await tx
              .update(schema.sysUsers)
              .set({
                name: input.name?.trim(),
                email: normalizedEmail,
                deptId: input.deptId,
                phoneEncrypted: sealedPhone?.encrypted,
                phoneHash: sealedPhone?.hash,
                updatedAt: new Date(),
              })
              .where(withDataScope(USER_DATA_SCOPE_COLS, actor, eq(schema.sysUsers.id, target.id)))
              .returning();
            if (!updated) throw DomainError.forbidden("errors.userOutsideDataScope");
            user = { ...target, ...updated, deptName: department.name };
          }

          if (input.roleIds !== undefined) {
            await tx.delete(schema.sysUserRoles).where(eq(schema.sysUserRoles.userId, target.id));
            if (roles.length > 0) {
              await tx
                .insert(schema.sysUserRoles)
                .values(roles.map((role) => ({ userId: target.id, roleId: role.id })));
            }
          }

          invalidate.user(target.id);
          return { before, after: toUserDto(user, roles) };
        },
        { audit: (diff) => diff },
      );
      return after;
    },

    async updateStatus(input: UpdateUserStatusInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      if (input.id === actor.userId && input.banned) {
        throw DomainError.badRequest("errors.disableSelf");
      }

      const { updated, revoked } = await authzService.withTransaction(
        async (tx, invalidate) => {
          const target = await verifyTargetUserGovernable(tx, input.id, actor, { lock: true });
          const banReason = input.banned ? input.banReason || null : null;
          const [saved] = await tx
            .update(schema.sysUsers)
            .set({ banned: input.banned, banReason, updatedAt: new Date() })
            .where(withDataScope(USER_DATA_SCOPE_COLS, actor, eq(schema.sysUsers.id, target.id)))
            .returning();
          if (!saved) throw DomainError.forbidden("errors.userOutsideDataScope");
          const revoked = input.banned
            ? await sessionGovernance.revokeSessionsForUser(tx, target.id)
            : [];
          const updated = toUserDto({ ...target, ...saved }, target.roles);
          invalidate.user(target.id);
          return { before: toUserDto(target, target.roles), updated, revoked };
        },
        {
          audit: ({ before, updated }) => ({ before, after: updated }),
        },
      );

      await sessionGovernance.publishSessionRevocations(revoked, {
        reason: SESSION_REVOKE_REASONS.USER_BANNED,
        copy: input.banReason
          ? {
              messageKey: "sessionRevocation.bannedWithReason",
              messageParams: { reason: input.banReason },
            }
          : { messageKey: "sessionRevocation.banned" },
      });
      return updated;
    },

    async resetPassword(
      input: ResetPasswordInput,
      actor: AuthzSnapshot,
    ): Promise<{ success: true }> {
      await sessionGovernance.resetUserPassword(input.id, input.newPassword, async (tx) => {
        const { id, username } = await verifyTargetUserGovernable(tx, input.id, actor, {
          lock: true,
        });
        return { id, username };
      });
      return { success: true };
    },

    async impersonate(input: ImpersonateUserRequest, actor: AuthzSnapshot) {
      if (input.actorSession.impersonatedBy !== null) {
        throw DomainError.forbidden("errors.alreadyImpersonating");
      }
      if (input.targetId === actor.userId) {
        throw DomainError.badRequest("errors.impersonateSelf");
      }
      return sessionGovernance.impersonateUser({
        targetUserId: input.targetId,
        actor: input.actorSession,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        async authorize(tx) {
          await verifyTargetUserGovernable(tx, input.targetId, actor, { isImpersonation: true });
        },
      });
    },

    async remove(
      input: DeleteUserRequest,
      actor: AuthzSnapshot,
    ): Promise<{ deleted: true; id: string }> {
      if (input.targetId === actor.userId) {
        throw DomainError.badRequest("errors.deleteSelf");
      }

      const { target, revoked } = await authzService.withTransaction(
        async (tx, invalidate) => {
          const governableTarget = await verifyTargetUserGovernable(tx, input.targetId, actor, {
            lock: true,
          });
          const revoked = await sessionGovernance.revokeSessionsForUser(tx, governableTarget.id);
          const [deleted] = await tx
            .delete(schema.sysUsers)
            .where(
              withDataScope(
                USER_DATA_SCOPE_COLS,
                actor,
                eq(schema.sysUsers.id, governableTarget.id),
              ),
            )
            .returning({ id: schema.sysUsers.id });
          if (!deleted) throw DomainError.forbidden("errors.userOutsideDataScope");
          invalidate.user(governableTarget.id);
          return { target: toUserDto(governableTarget, governableTarget.roles), revoked };
        },
        { audit: ({ target }) => ({ before: target, after: null }) },
      );

      await sessionGovernance.publishSessionRevocations(revoked, {
        reason: SESSION_REVOKE_REASONS.USER_DELETED,
        copy: { messageKey: "sessionRevocation.deleted" },
      });
      return { deleted: true, id: target.id };
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
