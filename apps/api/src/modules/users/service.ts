import { randomUUID } from "node:crypto";

import {
  type Database,
  type DbSelectable,
  type FieldCryptoKeyRing,
  isDeptInDataScope,
  schema,
  type TargetScopeAnchor,
  USER_DATA_SCOPE_COLS,
  withDataScope,
} from "@workspace/db";
import { type AuthzSnapshot, SESSION_REVOKE_REASONS } from "@workspace/shared";
import { eq, inArray, or } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  assertRoleGovernableByActor,
  type AuthzService,
  loadRoleBindingsByRoleId,
  verifyTargetUserGovernable,
} from "../authz/service";
import { prepareUserInsert } from "../sessions/credentials";
import type { SessionGovernanceService } from "../sessions/service";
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
) {
  const userQuery = createUserQueryRepo(db, fieldCryptoKeyRing);
  const { phoneField, hydrateUsers, findRawUserById } = userQuery;

  async function findScopedRawUserById(
    targetId: string,
    actor: AuthzSnapshot,
    source: DbSelectable = db,
    options: { lockForUpdate?: boolean } = {},
  ) {
    const existing = await findRawUserById(targetId, source, {
      actor,
      lockForUpdate: options.lockForUpdate,
    });
    if (!existing) {
      throw DomainError.notFound("errors.userNotFound");
    }
    if (!existing.inScope) {
      throw DomainError.forbidden("errors.userOutsideDataScope");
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

  async function assertTargetUserGovernableWithRaw(
    targetId: string,
    actor: AuthzSnapshot,
    options: { isImpersonation?: boolean; source?: DbSelectable; lockForUpdate?: boolean } = {},
  ) {
    const source = options.source ?? db;
    const raw = await findScopedRawUserById(targetId, actor, source, {
      lockForUpdate: options.lockForUpdate,
    });
    await verifyTargetUserGovernable(source, targetId, actor, {
      isImpersonation: options.isImpersonation,
      knownTargetUser: {
        id: raw.id,
        username: raw.username,
        name: raw.name,
        banned: raw.banned,
      },
      skipScopeCheck: true,
    });
    const hydrated = await hydrateUsers([raw], source);
    return { dto: hydrated[0]!, raw };
  }

  async function assertTargetUserGovernable(
    targetId: string,
    actor: AuthzSnapshot,
    options: { isImpersonation?: boolean; source?: DbSelectable; lockForUpdate?: boolean } = {},
  ): Promise<UserItemDto> {
    const { dto } = await assertTargetUserGovernableWithRaw(targetId, actor, options);
    return dto;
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
      throw DomainError.badRequest("errors.rolesMissing");
    }

    if (actor.isSuperAdmin) {
      return uniqueRoleIds;
    }

    const bindingsByRole = await loadRoleBindingsByRoleId(source, uniqueRoleIds);

    for (const role of roles) {
      await assertRoleGovernableByActor(source, actor, role, bindingsByRole.get(role.id), {
        anchor,
      });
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
      throw DomainError.badRequest("errors.assignedDepartmentNotFound");
    }
    if (dept.status === "disabled") {
      throw DomainError.badRequest("errors.assignDisabledDepartment");
    }

    const allowed = await isDeptInDataScope(source, actor, deptId, { allowOwnDeptForSelf: true });
    if (!allowed) {
      throw DomainError.forbidden("errors.departmentOutsideDataScope");
    }

    return { id: dept.id, path: dept.path };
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
          const validRoleIds = await validateAssignableRoles(tx, input.roleIds, actor, {
            targetDeptId: dept.id,
            targetDeptPath: dept.path,
            targetUserId: "__new__",
          });

          const [created] = await tx
            .insert(schema.sysUsers)
            .values(userInsert)
            .onConflictDoNothing()
            .returning({ id: schema.sysUsers.id });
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

          if (validRoleIds.length > 0) {
            await tx
              .insert(schema.sysUserRoles)
              .values(validRoleIds.map((roleId) => ({ userId, roleId })));
          }
          const createdDto = await assertTargetUserInScope(userId, actor, tx);
          invalidate.user(userId);
          return createdDto;
        },
        { afterCommit: (createdDto) => recordAuditDiff({ before: null, after: createdDto }) },
      );
    },

    async update(input: UpdateUserInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      const normalizedEmail = input.email?.trim().toLowerCase();
      let beforeSnapshot: UserItemDto | null = null;

      await authzService.withTransaction(async (tx, invalidate) => {
        const { dto: target, raw: lockedUser } = await assertTargetUserGovernableWithRaw(
          input.id,
          actor,
          { source: tx, lockForUpdate: true },
        );
        beforeSnapshot = target;

        let effectiveDeptId = lockedUser.deptId;
        let effectiveDeptPath: string | null = lockedUser.deptPath ?? null;

        if (input.deptId !== undefined && input.deptId !== lockedUser.deptId) {
          const nextDept = await ensureDepartmentExistsAndWritable(tx, input.deptId, actor);
          effectiveDeptId = nextDept.id;
          effectiveDeptPath = nextDept.path;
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
            .select({ id: schema.sysUsers.id })
            .from(schema.sysUsers)
            .where(eq(schema.sysUsers.email, normalizedEmail))
            .limit(1);
          if (dupEmail && dupEmail.id !== target.id) {
            throw DomainError.conflict("errors.emailTakenByAnother", { email: normalizedEmail });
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
            .update(schema.sysUsers)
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
            .where(withDataScope(USER_DATA_SCOPE_COLS, actor, eq(schema.sysUsers.id, target.id)))
            .returning({ id: schema.sysUsers.id });

          if (updatedRows.length === 0) {
            throw DomainError.forbidden("errors.userOutsideDataScope");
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
      recordAuditDiff({ before: beforeSnapshot, after: updated });
      return updated;
    },

    async updateStatus(input: UpdateUserStatusInput, actor: AuthzSnapshot): Promise<UserItemDto> {
      if (input.id === actor.userId && input.banned) {
        throw DomainError.badRequest("errors.disableSelf");
      }

      const { updated, revoked } = await authzService.withTransaction(
        async (tx, invalidate) => {
          const target = await assertTargetUserGovernable(input.id, actor, {
            source: tx,
            lockForUpdate: true,
          });

          let revoked: Awaited<ReturnType<SessionGovernanceService["banUser"]>> = [];
          if (input.banned) {
            revoked = await sessionGovernance.banUser(tx, {
              userId: target.id,
              banReason: input.banReason,
            });
          } else {
            await sessionGovernance.unbanUser(tx, target.id);
          }
          const updated = await assertTargetUserInScope(target.id, actor, tx);
          invalidate.user(target.id);
          return { target, updated, revoked };
        },
        {
          afterCommit: ({ target, updated }) => recordAuditDiff({ before: target, after: updated }),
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
      const { target, revoked } = await db.transaction(async (tx) => {
        const { raw: target } = await assertTargetUserGovernableWithRaw(input.id, actor, {
          source: tx,
          lockForUpdate: true,
        });
        const revoked = await sessionGovernance.setUserPassword(tx, {
          userId: target.id,
          newPassword: input.newPassword,
        });
        return { target, revoked };
      });

      recordAuditDiff({
        before: { id: target.id, username: target.username },
        after: { id: target.id, username: target.username, passwordReset: true },
      });
      await sessionGovernance.publishSessionRevocations(revoked, {
        reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        copy: { messageKey: "sessionRevocation.passwordReset" },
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

      // PostgreSQL cascades the deletion at commit. Capture the active Session IDs for SSE first.
      const { target, capturedSessions } = await authzService.withTransaction(
        async (tx, invalidate) => {
          const governableTarget = await assertTargetUserGovernable(input.targetId, actor, {
            source: tx,
            lockForUpdate: true,
          });

          const capturedSessions = await sessionGovernance.captureSessionsForUserDeletion(
            tx,
            governableTarget.id,
          );

          const deletedRows = await tx
            .delete(schema.sysUsers)
            .where(
              withDataScope(
                USER_DATA_SCOPE_COLS,
                actor,
                eq(schema.sysUsers.id, governableTarget.id),
              ),
            )
            .returning({ id: schema.sysUsers.id });

          if (deletedRows.length === 0) {
            throw DomainError.forbidden("errors.userOutsideDataScope");
          }

          invalidate.user(governableTarget.id);
          return { target: governableTarget, capturedSessions };
        },
        { afterCommit: ({ target }) => recordAuditDiff({ before: target, after: null }) },
      );

      await sessionGovernance.publishSessionRevocations(capturedSessions, {
        reason: SESSION_REVOKE_REASONS.USER_DELETED,
        copy: { messageKey: "sessionRevocation.deleted" },
      });
      return { deleted: true, id: target.id };
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
