import {
  buildDepartmentScopeFilter,
  schema,
  type DbSelectable,
  filterDeptIdsInDataScope,
  isSubtreeInDataScope,
} from "@tenson/db";
import {
  type AuthzSnapshot,
  DATA_SCOPES,
  DATA_SCOPE_VALUES,
  SUPER_ADMIN_ROLE_CODE,
  type DataScope,
} from "@tenson/shared";
import { and, asc, eq, inArray, ne, notExists, notInArray } from "drizzle-orm";

import { DomainError } from "../../lib/errors";

// 未指定受让 User 时，目录读取和 Role 写入按同一组可授予的规则类型判断。
// CUSTOM 还需逐一检查绑定，不能把 SELF 的部门树展示例外当成授权。
function grantableScopes(actor: AuthzSnapshot) {
  const scopes = new Set(actor.dataScopes.map((rule) => rule.dataScope));
  if (actor.isSuperAdmin || scopes.has(DATA_SCOPES.ALL))
    return new Set<DataScope>(DATA_SCOPE_VALUES);
  const allowed = new Set<DataScope>([DATA_SCOPES.CUSTOM]);
  if (scopes.size) allowed.add(DATA_SCOPES.SELF);
  if (scopes.has(DATA_SCOPES.DEPT_AND_CHILD)) allowed.add(DATA_SCOPES.DEPT_AND_CHILD);
  if (scopes.has(DATA_SCOPES.DEPT) || scopes.has(DATA_SCOPES.DEPT_AND_CHILD))
    allowed.add(DATA_SCOPES.DEPT);
  return allowed;
}

export function governableRoleFilter(db: DbSelectable, actor: AuthzSnapshot) {
  if (actor.isSuperAdmin) return undefined;
  const {
    sysRoles: roles,
    sysPermissions: permissions,
    sysRolePermissions: grants,
    sysRoleDepartments: bindings,
    sysDepartments: departments,
  } = schema;
  const scope = buildDepartmentScopeFilter(actor);
  return and(
    ne(roles.code, SUPER_ADMIN_ROLE_CODE),
    inArray(roles.dataScope, [...grantableScopes(actor)]),
    notExists(
      db
        .select({ id: grants.roleId })
        .from(grants)
        .innerJoin(permissions, eq(permissions.id, grants.permissionId))
        .where(and(eq(grants.roleId, roles.id), notInArray(permissions.code, actor.permissions))),
    ),
    scope &&
      notExists(
        db
          .select({ id: bindings.roleId })
          .from(bindings)
          .where(
            and(
              eq(bindings.roleId, roles.id),
              notInArray(
                bindings.deptId,
                db.select({ id: departments.id }).from(departments).where(scope),
              ),
            ),
          ),
      ),
  );
}

export async function listGovernableRoleOptions(db: DbSelectable, actor: AuthzSnapshot) {
  const { id, name } = schema.sysRoles;
  return db
    .select({ id, name })
    .from(schema.sysRoles)
    .where(governableRoleFilter(db, actor))
    .orderBy(asc(name), asc(id));
}

export interface TargetScopeAnchor {
  targetDeptId?: number | null;
  targetDeptPath?: string | null;
  targetUserId?: string;
}

/**
 * Anti-privilege-escalation guard: non-Super-Admins cannot modify, disable, delete, reset password,
 * assign roles to, or impersonate a Super Admin. Nobody may impersonate a Super Admin.
 */
function assertCanMutateTargetUser(
  actor: AuthzSnapshot,
  targetIsSuperAdmin: boolean,
  options: { isImpersonation?: boolean } = {},
): void {
  if (options.isImpersonation && targetIsSuperAdmin) {
    throw DomainError.forbidden("errors.superAdminImpersonation");
  }
  if (targetIsSuperAdmin && !actor.isSuperAdmin) {
    throw DomainError.forbidden("errors.superAdminUserProtected");
  }
}

/**
 * Anti-privilege-escalation guard: non-Super-Admins cannot grant Permissions they do not hold.
 */
export function assertPermissionsWithinActorScope(
  actor: AuthzSnapshot,
  requestedPermissions: readonly string[],
): void {
  if (actor.isSuperAdmin) {
    return;
  }
  const heldSet = new Set<string>(actor.permissions);
  const unauthorized = requestedPermissions.filter((code) => !heldSet.has(code));
  if (unauthorized.length > 0) {
    throw DomainError.forbidden("errors.scopePermissions", {
      permissions: unauthorized.join(", "),
    });
  }
}

/**
 * Anti-privilege-escalation guard: non-Super-Admins cannot configure or assign a Data Scope
 * broader than their own effective Data Scope.
 *
 * When `anchor` specifies the target User's Department (`targetDeptId` / `targetDeptPath`),
 * `DEPT_AND_CHILD` and `DEPT` scopes are verified against the anchored subtree/node so an
 * operator holding `DEPT_AND_CHILD` at a leaf + `CUSTOM([Root])` cannot escalate by assigning
 * a `DEPT_AND_CHILD` Role to a User placed in `Root`.
 */
export function assertDataScopeWithinActorScope(
  allowedDeptIds: ReadonlySet<number>,
  actor: AuthzSnapshot,
  targetScope: DataScope,
  targetCustomDeptIds: readonly number[] = [],
  anchor?: TargetScopeAnchor,
): void {
  if (actor.isSuperAdmin) {
    return;
  }

  const actorScopes = grantableScopes(actor);
  if (actorScopes.has(DATA_SCOPES.ALL)) {
    return;
  }

  switch (targetScope) {
    case DATA_SCOPES.ALL:
      throw DomainError.forbidden("errors.scopeAll");
    case DATA_SCOPES.DEPT_AND_CHILD:
      if (anchor?.targetDeptPath !== undefined) {
        if (!anchor.targetDeptPath || !isSubtreeInDataScope(actor, anchor.targetDeptPath)) {
          throw DomainError.forbidden("errors.scopeOutsideDepartmentTree");
        }
        return;
      }
      if (!actorScopes.has(DATA_SCOPES.DEPT_AND_CHILD)) {
        throw DomainError.forbidden("errors.scopeDepartmentTree");
      }
      return;
    case DATA_SCOPES.DEPT:
      if (anchor?.targetDeptId !== undefined) {
        if (anchor.targetDeptId === null || !allowedDeptIds.has(anchor.targetDeptId)) {
          throw DomainError.forbidden("errors.scopeOutsideDepartment");
        }
        return;
      }
      if (!actorScopes.has(DATA_SCOPES.DEPT)) {
        throw DomainError.forbidden("errors.scopeDepartment");
      }
      return;
    case DATA_SCOPES.CUSTOM: {
      const outOfScopeDeptId = targetCustomDeptIds.find((id) => !allowedDeptIds.has(id));
      if (outOfScopeDeptId !== undefined) {
        throw DomainError.forbidden("errors.scopeCustomDepartment", {
          departmentId: outOfScopeDeptId,
        });
      }
      return;
    }
    case DATA_SCOPES.SELF:
      if (!actorScopes.has(DATA_SCOPES.SELF)) {
        throw DomainError.forbidden("errors.scopeInactive");
      }
      if (anchor?.targetUserId !== undefined && anchor.targetUserId !== actor.userId) {
        const hasDeptAuthority =
          anchor.targetDeptId !== undefined &&
          anchor.targetDeptId !== null &&
          allowedDeptIds.has(anchor.targetDeptId);
        if (!hasDeptAuthority) {
          throw DomainError.forbidden("errors.scopeOtherUser");
        }
      }
      return;
  }
}

/**
 * Anti-privilege-escalation guard for User governance mutations (`update`, `updateStatus`,
 * `resetPassword`, `impersonate`, `remove`): ensures `actor` cannot govern a target User
 * holding Super Admin status, broader Permissions, or broader effective Data Scope than `actor`.
 */
export async function assertCanGovernTargetUsers(
  db: DbSelectable,
  actor: AuthzSnapshot,
  targets: readonly AuthzSnapshot[],
  options: { isImpersonation?: boolean } = {},
): Promise<void> {
  for (const target of targets) {
    assertCanMutateTargetUser(actor, target.isSuperAdmin, options);
    assertPermissionsWithinActorScope(actor, target.permissions);
  }
  const allowed = await allowedTargetDepartments(db, actor, targets);
  for (const target of targets) assertTargetDataScope(allowed, actor, target);
}

export async function allowedTargetDepartments(
  db: DbSelectable,
  actor: AuthzSnapshot,
  targets: readonly AuthzSnapshot[],
) {
  const deptIds = new Set<number>();
  for (const target of targets) {
    if (target.deptId !== null) deptIds.add(target.deptId);
    for (const rule of target.dataScopes) {
      for (const id of rule.customDeptIds) deptIds.add(id);
    }
  }

  // 只合并 Department 查询。每个 User 的 Data Scope 仍以自身的组织位置和身份为准。
  return filterDeptIdsInDataScope(db, actor, [...deptIds]);
}

export function assertTargetDataScope(
  allowed: ReadonlySet<number>,
  actor: AuthzSnapshot,
  target: AuthzSnapshot,
) {
  for (const rule of target.dataScopes) {
    assertDataScopeWithinActorScope(allowed, actor, rule.dataScope, rule.customDeptIds, {
      targetDeptId: target.deptId,
      targetDeptPath: target.deptPath,
      targetUserId: target.userId,
    });
  }
}
