import {
  type Database,
  type DbSelectable,
  type FieldCryptoKeyRing,
  filterDeptIdsInDataScope,
  schema,
  USER_DATA_SCOPE_COLS,
  withDataScope,
} from "@tenson/db";
import { SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import {
  type AuthzSnapshot,
  createInitialPasswordSchema,
  SESSION_REVOKE_REASONS,
} from "@tenson/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { revokeApiKeysForUsers } from "../api-keys/service";
import {
  assertSuperAdminRemains,
  loadAssignedRoles,
  loadRoleBindingsByRoleId,
  replaceUserRoleBindings,
} from "../authz/bindings";
import {
  assertRoleGovernableByActor,
  type AuthzService,
  loadUserRecord,
  type TargetScopeAnchor,
  verifyTargetUserGovernable,
  verifyTargetUsersGovernable,
} from "../authz/service";
import { validatePasswordForWrite } from "../sessions/password-policy";
import type { SessionGovernanceService } from "../sessions/service";
import type { SettingsReader } from "../settings/reader";
import {
  type CreatedUser,
  departmentAssignmentError,
  type UserCreation,
  type UserCreationInput,
} from "./creation";
import { createUserQueryRepo, type ListUsersInput, type UserFilterInput } from "./query";
import type {
  userIdParamSchema,
  updateUserBodySchema,
  updateUserStatusBodySchema,
  resetUserPasswordBodySchema,
  BatchUserStatusInput,
  UserItemDto,
} from "./schema";

export type { ListUsersInput, UserFilterInput };

export type CreateUserInput = Omit<UserCreationInput, "banned">;

type UserIdParams = z.infer<typeof userIdParamSchema>;
export type UpdateUserInput = UserIdParams & z.infer<typeof updateUserBodySchema>;
export type UpdateUserStatusInput = UserIdParams & z.infer<typeof updateUserStatusBodySchema>;
export type ResetPasswordInput = UserIdParams & z.infer<typeof resetUserPasswordBodySchema>;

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
  createUsers: UserCreation,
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
    const allowed = await filterDeptIdsInDataScope(source, actor, dept ? [dept.id] : [], {
      allowOwnDeptForSelf: true,
    });
    const error = departmentAssignmentError(dept, allowed);
    if (error) throw error;
    return dept!;
  }

  function createdUserDto({ row, department, roles }: CreatedUser): UserItemDto {
    return toUserDto({ ...row, deptName: department.name }, roles);
  }

  async function changeStatus(
    input: UpdateUserStatusInput | BatchUserStatusInput,
    actor: AuthzSnapshot,
  ) {
    const batch = "userIds" in input;
    const ids = batch ? input.userIds : [input.id];
    if (input.banned && ids.includes(actor.userId)) {
      throw DomainError.badRequest("errors.disableSelf");
    }

    const banReason = !batch && input.banned ? input.banReason || null : null;
    const result = await authzService.withTransaction(
      async (tx, invalidate) => {
        if (input.banned) await assertSuperAdminRemains(tx, actor, ids);
        const verified = await verifyTargetUsersGovernable(tx, ids, actor, { lock: true });
        // 跨页勾选后状态可能已变。批量操作只改变状态不同的 User，保留已有停用原因。
        const targets = batch ? verified.filter((user) => user.banned !== input.banned) : verified;
        const changedIds = targets.map(({ id }) => id);
        if (!changedIds.length) return { before: [], after: [], revoked: [], changed: [] };
        const users = schema.sysUsers;
        const saved = await tx
          .update(users)
          .set({
            banned: input.banned,
            bannedAt: input.banned
              ? sql`case when ${users.banned} then ${users.bannedAt} else now() end`
              : null,
            banReason,
            updatedAt: new Date(),
          })
          .where(withDataScope(USER_DATA_SCOPE_COLS, actor, inArray(users.id, changedIds)))
          .returning({
            id: users.id,
            banned: users.banned,
            banReason: users.banReason,
            updatedAt: users.updatedAt,
          });
        if (saved.length !== targets.length)
          throw DomainError.forbidden("errors.userOutsideDataScope");
        if (input.banned) await revokeApiKeysForUsers(tx, changedIds);
        const revoked = input.banned
          ? await sessionGovernance.revokeSessionsForUsers(tx, changedIds)
          : [];
        invalidate.users(changedIds);
        if (batch) {
          // 批量审计按 ID 对齐前后状态，不展开手机号等无关的个人资料。
          const byId = new Map(
            saved.map(({ id, banned, banReason }) => [id, { id, banned, banReason }]),
          );
          return {
            before: targets.map(({ id, banned, banReason }) => ({ id, banned, banReason })),
            after: changedIds.map((id) => byId.get(id)!),
            revoked,
            changed: targets.map(({ id, username }) => ({ id, username, banned: input.banned })),
          };
        }
        const target = targets[0]!;
        const updated = toUserDto({ ...target, ...saved[0]! }, target.roles);
        return { before: toUserDto(target, target.roles), after: updated, revoked, updated };
      },
      { audit: ({ before, after }) => ({ before, after }) },
    );

    await sessionGovernance.publishSessionRevocations(result.revoked, {
      reason: SESSION_REVOKE_REASONS.USER_BANNED,
      copy: banReason
        ? {
            messageKey: "sessionRevocation.bannedWithReason",
            messageParams: { reason: banReason },
          }
        : { messageKey: "sessionRevocation.banned" },
    });
    return result;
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
      const phone = phoneField.unseal(raw.id, raw.phoneEncrypted);
      return {
        id: raw.id,
        phone,
        phoneMasked: phoneField.mask(phone),
      };
    },

    async create(input: CreateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      if (input.password !== null)
        await validatePasswordForWrite(settings, input.password, createInitialPasswordSchema);
      const normalizedUsername = input.username.trim().toLowerCase();
      const normalizedEmail = input.email.trim().toLowerCase();
      const [created] = await createUsers([input], actor, {
        async onConflict(tx) {
          const conflicts = await tx
            .select({ username: schema.sysUsers.username, email: schema.sysUsers.email })
            .from(schema.sysUsers)
            .where(
              and(
                isNull(schema.sysUsers.deletedAt),
                or(
                  sql`lower(${schema.sysUsers.username}) = ${normalizedUsername}`,
                  sql`lower(${schema.sysUsers.email}) = ${normalizedEmail}`,
                ),
              ),
            );
          if (conflicts.some(({ username }) => username.toLowerCase() === normalizedUsername)) {
            throw DomainError.conflict("errors.usernameTaken", { username: normalizedUsername });
          }
          if (conflicts.some(({ email }) => email.toLowerCase() === normalizedEmail)) {
            throw DomainError.conflict("errors.emailTaken", { email: normalizedEmail });
          }
          throw DomainError.conflict("errors.duplicateResource");
        },
        audit: ([result]) => ({ before: null, after: createdUserDto(result!) }),
        statusCode: 201,
      });
      return createdUserDto(created!);
    },

    async update(input: UpdateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      const normalizedEmail = input.email?.trim().toLowerCase();
      const sealedPhone =
        input.phone === undefined ? undefined : phoneField.seal(input.id, input.phone);
      const { after } = await authzService.withTransaction(
        async (tx, invalidate) => {
          if (input.roleIds !== undefined) {
            await assertSuperAdminRemains(tx, actor, [input.id], input.roleIds);
          }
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

          if (target.serviceAccount && roles.some(({ code }) => code === SUPER_ADMIN_ROLE_CODE))
            throw DomainError.forbidden("errors.assignSuperAdmin");

          if (normalizedEmail && normalizedEmail !== target.email.toLowerCase()) {
            const [duplicate] = await tx
              .select({ id: schema.sysUsers.id })
              .from(schema.sysUsers)
              .where(
                and(
                  isNull(schema.sysUsers.deletedAt),
                  sql`lower(${schema.sysUsers.email}) = ${normalizedEmail}`,
                ),
              );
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
            await replaceUserRoleBindings(tx, target.id, roles);
          }

          invalidate.user(target.id);
          return { before, after: toUserDto(user, roles) };
        },
        { audit: (diff) => diff },
      );
      return after;
    },

    async updateStatus(input: UpdateUserStatusInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      const { updated } = await changeStatus(input, actor);
      return updated!;
    },

    async batchUpdateStatus(input: BatchUserStatusInput, actor: AuthzSnapshot) {
      const { changed } = await changeStatus(input, actor);
      return changed!;
    },

    async resetPassword(
      input: ResetPasswordInput,
      actor: AuthzSnapshot,
    ): Promise<{ success: true }> {
      await sessionGovernance.resetUserPassword(
        input.id,
        input.newPassword,
        input.mustChangePassword ?? false,
        async (tx) => {
          const { id, username } = await verifyTargetUserGovernable(tx, input.id, actor, {
            lock: true,
          });
          return { id, username };
        },
      );
      return { success: true };
    },

    async resetMfa(id: string, actor: AuthzSnapshot): Promise<{ success: true }> {
      if (id === actor.userId) {
        throw DomainError.badRequest("errors.mfaResetSelf");
      }
      await sessionGovernance.mfa.resetUserMfa(id, async (tx) => {
        const { id: targetId, username } = await verifyTargetUserGovernable(tx, id, actor, {
          lock: true,
        });
        return { id: targetId, username };
      });
      return { success: true };
    },

    async unlockLogin(id: string, actor: AuthzSnapshot) {
      const target = await verifyTargetUserGovernable(db, id, actor);
      await sessionGovernance.unlockLogin(target.username);
      recordAuditDiff({ meta: { userId: target.id, username: target.username } });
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
          await assertSuperAdminRemains(tx, actor, [input.targetId]);
          const governableTarget = await verifyTargetUserGovernable(tx, input.targetId, actor, {
            lock: true,
          });
          const revoked = await sessionGovernance.revokeSessionsForUsers(tx, [governableTarget.id]);
          await revokeApiKeysForUsers(tx, [governableTarget.id]);
          await sessionGovernance.deleteResetTokensForUsers(tx, [governableTarget.id]);
          await sessionGovernance.mfa.deleteMfaDataForUsers(tx, [governableTarget.id]);
          await replaceUserRoleBindings(tx, governableTarget.id, []);
          const archivedAt = new Date();
          const [archived] = await tx
            .update(schema.sysUsers)
            // Also set `banned = true` so pre-soft-delete replicas running during a rolling
            // upgrade immediately reject sign-in and session validation for archived Users.
            .set({ deletedAt: archivedAt, banned: true, updatedAt: archivedAt })
            .where(
              withDataScope(
                USER_DATA_SCOPE_COLS,
                actor,
                and(eq(schema.sysUsers.id, governableTarget.id), isNull(schema.sysUsers.deletedAt)),
              ),
            )
            .returning({ id: schema.sysUsers.id });
          if (!archived) throw DomainError.forbidden("errors.userOutsideDataScope");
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
