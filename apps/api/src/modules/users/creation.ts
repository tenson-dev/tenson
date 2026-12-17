import { randomUUID } from "node:crypto";

import {
  type DbSelectable,
  type FieldCryptoKeyRing,
  filterDeptIdsInDataScope,
  schema,
} from "@workspace/db";
import { type AuthzSnapshot, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { asc, inArray } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import type { AuditDiffCapture } from "../../middlewares/audit";
import { insertUserRoleBindings, loadRoleBindingsByRoleId } from "../authz/bindings";
import {
  assertRoleGovernableByActor,
  type AuthzService,
  type DatabaseTransaction,
  type RoleGovernanceTarget,
} from "../authz/service";
import { prepareUserInserts } from "../sessions/credentials";
import { createUserPhoneField, type createUserBodySchema } from "./schema";

type CreateUserBody = z.infer<typeof createUserBodySchema>;
export type UserCreationInput = Readonly<Omit<CreateUserBody, "roleIds" | "password">> & {
  readonly roleIds: Readonly<CreateUserBody["roleIds"]>;
  readonly banned?: boolean;
  readonly password: string | null;
};

type Department = Pick<schema.DepartmentRow, "id" | "name" | "path" | "status">;

export interface CreatedUser {
  row: typeof schema.sysUsers.$inferSelect;
  department: Department;
  roles: schema.RoleRow[];
}

export function departmentAssignmentError(
  department: Department | undefined,
  allowed: ReadonlySet<number>,
) {
  if (!department) return DomainError.badRequest("errors.assignedDepartmentNotFound");
  if (department.status === "disabled")
    return DomainError.badRequest("errors.assignDisabledDepartment");
  if (!allowed.has(department.id))
    return DomainError.forbidden("errors.departmentOutsideDataScope");
}

export async function loadUserCreationPolicy(
  db: DbSelectable,
  actor: AuthzSnapshot,
  departmentIds: readonly number[],
  roleIds: readonly number[],
) {
  const allowedDepartments = await filterDeptIdsInDataScope(db, actor, departmentIds, {
    allowOwnDeptForSelf: true,
  });
  const bindings = actor.isSuperAdmin ? undefined : await loadRoleBindingsByRoleId(db, roleIds);
  const checks = new Map<string, Promise<void>>();
  return {
    departmentError: (department?: Department) =>
      departmentAssignmentError(department, allowedDepartments),
    assertAssignableRole(role: RoleGovernanceTarget & { id: number }, department?: Department) {
      const key = String(role.id) + ":" + (department?.id ?? "");
      let check = checks.get(key);
      if (!check) {
        check = assertRoleGovernableByActor(db, actor, role, bindings?.get(role.id), {
          anchor: department
            ? {
                targetDeptId: department.id,
                targetDeptPath: department.path,
                targetUserId: "__new__",
              }
            : undefined,
        });
        checks.set(key, check);
      }
      return check;
    },
  };
}

const USER_INSERT_CHUNK_SIZE = 200;

export function createUserCreation(authz: AuthzService, fieldCryptoKeyRing: FieldCryptoKeyRing) {
  const phone = createUserPhoneField(fieldCryptoKeyRing);

  return async function createUsers(
    inputs: readonly UserCreationInput[],
    actor: AuthzSnapshot,
    options: {
      bulk?: boolean;
      authorize?: (tx: DatabaseTransaction) => Promise<AuthzSnapshot>;
      onConflict: (tx: DatabaseTransaction) => Promise<never>;
      audit: (users: readonly CreatedUser[]) => AuditDiffCapture;
      statusCode?: number;
    },
  ): Promise<CreatedUser[]> {
    // Hashing and encryption are independent of the state protected by the write transaction.
    const prepared = await prepareUserInserts(
      inputs.map((input) => {
        const id = randomUUID();
        const sealed = phone.seal(id, input.phone);
        return {
          id,
          username: input.username.trim().toLowerCase(),
          name: input.name.trim(),
          email: input.email.trim().toLowerCase(),
          password: input.password,
          serviceAccount: input.password === null,
          banned: input.banned,
          bannedAt: input.banned ? new Date() : null,
          mustChangePassword: input.mustChangePassword,
          deptId: input.deptId,
          createdBy: actor.userId,
          phoneEncrypted: sealed.encrypted,
          phoneHash: sealed.hash,
        };
      }),
      options.bulk ?? false,
    );

    return authz.withTransaction(
      async (tx, invalidate) => {
        const departmentIds = [...new Set(inputs.map(({ deptId }) => deptId))];
        const roleIds = [...new Set(inputs.flatMap(({ roleIds }) => roleIds))];
        // Keep the Department path/status and Role bindings stable from validation through commit.
        const departments = await tx
          .select()
          .from(schema.sysDepartments)
          .where(inArray(schema.sysDepartments.id, departmentIds))
          .orderBy(asc(schema.sysDepartments.id))
          .for("share");
        const roles = await tx
          .select()
          .from(schema.sysRoles)
          .where(inArray(schema.sysRoles.id, roleIds))
          .orderBy(asc(schema.sysRoles.id))
          .for("share");
        const departmentById = new Map(
          departments.map((department) => [department.id, department]),
        );
        const roleById = new Map(roles.map((role) => [role.id, role]));
        // A disabled target Department is a validation error, including when it is the
        // importer's own Department and would also invalidate their authorization.
        if (options.authorize && departments.some(({ status }) => status === "disabled"))
          throw DomainError.badRequest("errors.assignDisabledDepartment");
        const current = options.authorize ? await options.authorize(tx) : actor;
        const policy = await loadUserCreationPolicy(tx, current, departmentIds, roleIds);
        const assignments: { department: Department; roles: schema.RoleRow[] }[] = [];
        for (const input of inputs) {
          const department = departmentById.get(input.deptId);
          const error = policy.departmentError(department);
          if (error) throw error;
          const targetRoles = [...new Set(input.roleIds)].map((id) => {
            const role = roleById.get(id);
            if (!role) throw DomainError.badRequest("errors.rolesMissing");
            if (input.password === null && role.code === SUPER_ADMIN_ROLE_CODE)
              throw DomainError.forbidden("errors.assignSuperAdmin");
            return role;
          });
          for (const role of targetRoles) await policy.assertAssignableRole(role, department);
          assignments.push({ department: department!, roles: targetRoles });
        }

        const inserted: CreatedUser["row"][] = [];
        for (let offset = 0; offset < prepared.length; offset += USER_INSERT_CHUNK_SIZE) {
          const chunk = prepared.slice(offset, offset + USER_INSERT_CHUNK_SIZE);
          const rows = await tx
            .insert(schema.sysUsers)
            .values(chunk)
            .onConflictDoNothing()
            .returning();
          if (rows.length !== chunk.length) return options.onConflict(tx);
          inserted.push(...rows);
        }
        const userById = new Map(inserted.map((row) => [row.id, row]));
        const created = prepared.map((entry, index) => ({
          row: userById.get(entry.id)!,
          ...assignments[index]!,
        }));
        const bindings = created.flatMap(({ row, roles }) =>
          roles.map((role) => ({ userId: row.id, roleId: role.id })),
        );
        await insertUserRoleBindings(tx, bindings);
        invalidate.users(created.map(({ row }) => row.id));
        return created;
      },
      { audit: options.audit, statusCode: options.statusCode },
    );
  };
}

export type UserCreation = ReturnType<typeof createUserCreation>;
