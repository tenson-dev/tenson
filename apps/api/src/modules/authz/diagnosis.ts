import {
  buildDepartmentScopeFilter,
  type Database,
  type DatabaseTransaction,
  type DataScopeVerdict,
  type DbSelectable,
  explainDataScope,
  matchesKeyword,
  schema,
  USER_DATA_SCOPE_COLS,
  withDataScope,
} from "@tenson/db";
import { type AuthzSnapshot, type PermissionCode, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { and, eq, isNull, notExists, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { loadAssignedRoles, loadRoleBindingsByRoleId, type RoleBindingsDetail } from "./bindings";
import type { AccessDiagnosis, DiagnosisQuery } from "./schema";
import { buildUserAuthzSnapshot } from "./service";

const {
  sysUsers: users,
  sysDepartments: departments,
  sysRoles: roles,
  sysUserRoles: assignments,
  sysApiKeys: keys,
} = schema;
const userFields = {
  id: users.id,
  username: users.username,
  name: users.name,
  banned: users.banned,
  serviceAccount: users.serviceAccount,
};
const previewSize = 20;

function targetFilter(db: DbSelectable, actor: AuthzSnapshot) {
  return withDataScope(
    USER_DATA_SCOPE_COLS,
    actor,
    isNull(users.deletedAt),
    actor.isSuperAdmin
      ? undefined
      : notExists(
          db
            .select({ id: roles.id })
            .from(assignments)
            .innerJoin(roles, eq(roles.id, assignments.roleId))
            .where(
              and(
                eq(assignments.userId, users.id),
                eq(roles.code, SUPER_ADMIN_ROLE_CODE),
                eq(roles.status, "active"),
              ),
            ),
        ),
  );
}

export async function searchDiagnosisUsers(
  db: DbSelectable,
  actor: AuthzSnapshot,
  keyword?: string,
) {
  const items = await db
    .select(userFields)
    .from(users)
    .where(and(targetFilter(db, actor), matchesKeyword(keyword, users.username, users.name)))
    .orderBy(users.username, users.id)
    .limit(previewSize);
  return { items };
}

// 调用者已通过目标 User 范围校验。Impersonation 不能借用被模拟者的个人密钥可见性。
export function canInspectDiagnosisKeys(
  actor: Pick<AuthzSnapshot, "isSuperAdmin" | "userId">,
  target: Pick<AccessDiagnosis["user"], "id" | "serviceAccount">,
  impersonating: boolean,
) {
  return (
    target.serviceAccount || (!impersonating && (actor.isSuperAdmin || actor.userId === target.id))
  );
}

async function activeKeys(db: DbSelectable, userId: string) {
  // 诊断使用独立投影，避免密钥管理接口的使用 IP 等字段进入响应。
  const rows = await db
    .select({
      id: keys.id,
      name: keys.name,
      prefix: keys.prefix,
      expiresAt: keys.expiresAt,
      permissions: keys.permissions,
    })
    .from(keys)
    .where(
      and(
        eq(keys.userId, userId),
        isNull(keys.revokedAt),
        sql`${keys.expiresAt} > clock_timestamp()`,
      ),
    )
    .orderBy(keys.name, keys.id);
  return rows.map((row) => ({ ...row, expiresAt: row.expiresAt.toISOString() }));
}

async function coverage(tx: DatabaseTransaction, actor: AuthzSnapshot, target: AuthzSnapshot) {
  const covered = buildDepartmentScopeFilter(target);
  const visible = and(covered, buildDepartmentScopeFilter(actor, { allowOwnDeptForSelf: true }));
  const total = await tx.$count(departments, covered);
  const visibleDepartmentCount = await tx.$count(departments, visible);
  const departmentPreview = await tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(visible)
    .orderBy(departments.sortOrder, departments.id)
    .limit(previewSize);
  return {
    visibleDepartmentCount,
    hiddenDepartmentCount: total - visibleDepartmentCount,
    departmentPreview,
  };
}

type AssignedRoles = Awaited<ReturnType<typeof loadAssignedRoles>>;

export function explainPermissions(
  codes: readonly PermissionCode[],
  assigned: AssignedRoles,
  bindings: ReadonlyMap<number, RoleBindingsDetail>,
  banned: boolean,
  keyPermissions?: readonly string[],
) {
  const catalog = new Set<string>(codes);
  const sources = new Map<string, { sourceRoleIds: number[]; disabledRoleIds: number[] }>();
  for (const role of assigned) {
    const grants =
      role.code === SUPER_ADMIN_ROLE_CODE ? codes : bindings.get(role.id)!.permissionCodes;
    for (const code of grants) {
      if (!catalog.has(code)) continue;
      const source = sources.get(code) ?? { sourceRoleIds: [], disabledRoleIds: [] };
      (role.status === "active" ? source.sourceRoleIds : source.disabledRoleIds).push(role.id);
      sources.set(code, source);
    }
  }
  const allowed = keyPermissions && new Set(keyPermissions);
  return Array.from(sources, ([code, source]) => {
    const granted = source.sourceRoleIds.length > 0;
    const excludedByApiKey = granted && allowed !== undefined && !allowed.has(code);
    return {
      code,
      ...source,
      excludedByApiKey,
      effective: !banned && granted && !excludedByApiKey,
    };
  }).sort((a, b) => a.code.localeCompare(b.code));
}

export function explainVerdict(
  banned: boolean,
  permissionCode: string | undefined,
  permissions: AccessDiagnosis["permissions"],
  scope: DataScopeVerdict | null,
): Pick<AccessDiagnosis, "verdict" | "reason"> {
  if (banned) return { verdict: "denied", reason: "user_disabled" };
  if (permissionCode) {
    const grant = permissions.find((item) => item.code === permissionCode);
    if (!grant?.sourceRoleIds.length) return { verdict: "denied", reason: "permission_missing" };
    if (grant.excludedByApiKey) return { verdict: "denied", reason: "api_key_restricted" };
  }
  if (scope === "denied") return { verdict: scope, reason: "scope_denied" };
  if (scope === "conditional") return { verdict: scope, reason: "creator_required" };
  return { verdict: "allowed", reason: "granted" };
}

export async function diagnoseAccess(
  db: Database,
  actor: AuthzSnapshot,
  impersonating: boolean,
  input: DiagnosisQuery,
  codes: readonly PermissionCode[],
): Promise<AccessDiagnosis> {
  // 目标、绑定与覆盖范围读取同一个实时快照，避免并发调岗导致越界披露。
  return db.transaction(
    async (tx): Promise<AccessDiagnosis> => {
      const [record] = await tx
        .select({
          user: userFields,
          deptId: users.deptId,
          deptName: departments.name,
          deptPath: departments.path,
        })
        .from(users)
        .leftJoin(departments, eq(users.deptId, departments.id))
        .where(and(eq(users.id, input.targetUserId), targetFilter(tx, actor)));
      if (!record) throw DomainError.notFound("errors.userNotFound");
      const { user } = record;
      let deptPath: string | undefined;
      if (input.targetDeptId !== undefined) {
        const [dept] = await tx
          .select({ path: departments.path })
          .from(departments)
          .where(
            and(
              eq(departments.id, input.targetDeptId),
              buildDepartmentScopeFilter(actor, { allowOwnDeptForSelf: true }),
            ),
          );
        if (!dept) throw DomainError.forbidden("errors.diagnosisDepartmentDenied");
        deptPath = dept.path;
      }
      const apiKeys = canInspectDiagnosisKeys(actor, user, impersonating)
        ? await activeKeys(tx, user.id)
        : [];
      const key = apiKeys.find((item) => item.id === input.apiKeyId);
      if (input.apiKeyId && !key) throw DomainError.notFound("errors.apiKeyNotFound");
      const assigned = await loadAssignedRoles(tx, [user.id]);
      const bindings = await loadRoleBindingsByRoleId(
        tx,
        assigned.map((role) => role.id),
      );
      const target = buildUserAuthzSnapshot(user.id, record, assigned, bindings, codes);
      const permissions = explainPermissions(
        codes,
        assigned,
        bindings,
        user.banned,
        key?.permissions,
      );
      const checkRecord = input.targetDeptId !== undefined || input.createdByUserId !== undefined;
      const scope = explainDataScope(target, {
        deptId: input.targetDeptId,
        deptPath,
        createdByUserId: input.createdByUserId,
      });
      return {
        user,
        // Bearer credentials never inherit Super Admin bypass (ADR-0032).
        isSuperAdmin: target.isSuperAdmin && !key,
        roles: assigned.map(({ id, code, name, status, dataScope }) => ({
          id,
          code,
          name,
          status,
          dataScope,
          inactiveReason: status === "disabled" ? "role_disabled" : null,
        })),
        permissions,
        apiKeys,
        dataScopes: scope.rules.map((rule) => ({
          ...rule,
          verdict: checkRecord ? rule.verdict : null,
          reason: checkRecord ? rule.reason : null,
        })),
        ...(await coverage(tx, actor, target)),
        ...explainVerdict(
          user.banned,
          input.permissionCode,
          permissions,
          checkRecord ? scope.verdict : null,
        ),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
