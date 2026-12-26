import {
  type AuthzSnapshot,
  DATA_SCOPES,
  isLtreeDescendantOrEqual,
  isValidLtreePath,
} from "@tenson/shared";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import type { Database } from "./client";
import { sysUsers } from "./schema/auth";
import { sysDepartments } from "./schema/departments";
import { sysFiles } from "./schema/files";

export const DEPT_TREE_ADVISORY_LOCK_KEY = 738201941;

export interface InvalidLtreePathEvent {
  readonly context: string;
  readonly pathPreview: string;
  readonly pathLength: number;
  readonly userId?: string;
}

export type InvalidLtreePathLogger = (event: InvalidLtreePathEvent) => void;

const MAX_LOGGED_PATH_PREVIEW = 128;

function defaultInvalidLtreePathLogger(event: InvalidLtreePathEvent): void {
  process.stderr.write(
    `${JSON.stringify({
      level: "warn",
      scope: "db:data-scope",
      message: "Rejected malformed Department ltree path; failing closed",
      ...event,
    })}\n`,
  );
}

let invalidLtreePathLogger: InvalidLtreePathLogger = defaultInvalidLtreePathLogger;

export function setInvalidLtreePathLogger(customLogger?: InvalidLtreePathLogger): void {
  invalidLtreePathLogger = customLogger ?? defaultInvalidLtreePathLogger;
}

function reportInvalidLtreePath(context: string, rawPath: unknown, userId?: string): void {
  const pathText = typeof rawPath === "string" ? rawPath : String(rawPath);
  const pathPreview =
    pathText.length > MAX_LOGGED_PATH_PREVIEW
      ? `${pathText.slice(0, MAX_LOGGED_PATH_PREVIEW)}...`
      : pathText;
  try {
    invalidLtreePathLogger({
      context,
      pathPreview,
      pathLength: typeof rawPath === "string" ? rawPath.length : 0,
      ...(userId ? { userId } : {}),
    });
  } catch {
    // Never let warning logging disrupt fail-closed Data Scope evaluation.
  }
}

export type DbSelectable = Pick<Database, "select">;

export interface DataScopeColumns {
  deptId: PgColumn;
  createdBy: PgColumn;
}

/** Canonical Data Scope column mapping for `sys_users` queries and mutations. */
export const USER_DATA_SCOPE_COLS: DataScopeColumns = {
  deptId: sysUsers.deptId,
  createdBy: sysUsers.createdBy,
};

/** Canonical Data Scope column mapping for `sys_files` queries and controlled downloads. */
export const FILE_DATA_SCOPE_COLS: DataScopeColumns = {
  deptId: sysFiles.deptId,
  createdBy: sysFiles.createdBy,
};

/**
 * Builds a type-safe SQL predicate matching rows whose `deptIdCol` falls anywhere inside
 * the Department `ltree` subtree rooted at `rootPath` (inclusive).
 * Fails closed (`1 = 0`) if `rootPath` is not a valid integer-ID `ltree` path.
 */
export function buildDeptSubtreeFilter(deptIdCol: PgColumn, rootPath: string): SQL {
  if (!isValidLtreePath(rootPath)) {
    reportInvalidLtreePath("buildDeptSubtreeFilter", rootPath);
    return sql`1 = 0`;
  }
  return sql`${deptIdCol} IN (SELECT ${sysDepartments.id} FROM ${sysDepartments} WHERE ${sysDepartments.path} <@ ${rootPath}::ltree)`;
}

/**
 * Resolves a Department ID into an `ltree` subtree filter predicate for `deptIdCol`.
 * Returns `null` when the Department ID does not exist (callers should short-circuit to empty results).
 */
export async function resolveDeptSubtreeFilter(
  db: DbSelectable,
  deptIdCol: PgColumn,
  deptId: number,
): Promise<SQL | null> {
  const [dept] = await db
    .select({ path: sysDepartments.path })
    .from(sysDepartments)
    .where(eq(sysDepartments.id, deptId))
    .limit(1);

  if (!dept) {
    return null;
  }

  return buildDeptSubtreeFilter(deptIdCol, dept.path);
}

/**
 * Checks whether an operator's Data Scope governs the ENTIRE Department subtree rooted at
 * `targetRootPath` (including all existing and future descendants).
 *
 * Unlike `isDeptInDataScope` (which matches a single Department node via `DEPT`/`CUSTOM`),
 * subtree governance requires `Super Admin`, `ALL`, or `DEPT_AND_CHILD` with `targetRootPath <@ actor.deptPath`.
 */
export function isSubtreeInDataScope(authz: AuthzSnapshot, targetRootPath: string): boolean {
  if (authz.isSuperAdmin) {
    return true;
  }
  if (authz.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL)) {
    return true;
  }
  const hasSubtreeScope = authz.dataScopes.some(
    (rule) => rule.dataScope === DATA_SCOPES.DEPT_AND_CHILD,
  );
  if (hasSubtreeScope && authz.deptPath !== null) {
    if (!isValidLtreePath(authz.deptPath)) {
      reportInvalidLtreePath("isSubtreeInDataScope:actor", authz.deptPath, authz.userId);
      return false;
    }
    if (!isValidLtreePath(targetRootPath)) {
      reportInvalidLtreePath("isSubtreeInDataScope:target", targetRootPath, authz.userId);
      return false;
    }
    return isLtreeDescendantOrEqual(targetRootPath, authz.deptPath);
  }
  return false;
}

type ScopeActor = Pick<
  AuthzSnapshot,
  "userId" | "isSuperAdmin" | "deptId" | "deptPath" | "dataScopes"
>;
type ScopeRule = ScopeActor["dataScopes"][number];
type Clause =
  | { kind: "all" }
  | { kind: "exact"; ids: readonly number[] }
  | { kind: "subtree"; path: string }
  | { kind: "self"; userId: string }
  | { kind: "none" };

// SQL 与诊断都先把相对范围绑定到同一个 User，缺少组织锚点时不产生授权。
function resolveRule(actor: ScopeActor, rule: ScopeRule): Clause {
  switch (rule.dataScope) {
    case DATA_SCOPES.ALL:
      return { kind: "all" };
    case DATA_SCOPES.DEPT:
      return actor.deptId === null ? { kind: "none" } : { kind: "exact", ids: [actor.deptId] };
    case DATA_SCOPES.CUSTOM:
      return { kind: "exact", ids: rule.customDeptIds };
    case DATA_SCOPES.DEPT_AND_CHILD:
      return isValidLtreePath(actor.deptPath)
        ? { kind: "subtree", path: actor.deptPath }
        : { kind: "none" };
    case DATA_SCOPES.SELF:
      return { kind: "self", userId: actor.userId };
  }
}

export const DATA_SCOPE_VERDICTS = ["allowed", "conditional", "denied"] as const;
export type DataScopeVerdict = (typeof DATA_SCOPE_VERDICTS)[number];
export const DATA_SCOPE_REASONS = [
  "all_records",
  "department_match",
  "department_mismatch",
  "department_required",
  "creator_match",
  "creator_mismatch",
  "creator_required",
  "missing_anchor",
] as const;

export function explainDataScope(
  actor: ScopeActor,
  record: { deptId?: number; deptPath?: string; createdByUserId?: string },
) {
  function evaluate(clause: Clause): {
    verdict: DataScopeVerdict;
    reason: (typeof DATA_SCOPE_REASONS)[number];
  } {
    switch (clause.kind) {
      case "all":
        return { verdict: "allowed", reason: "all_records" };
      case "exact":
      case "subtree": {
        if (record.deptId === undefined)
          return { verdict: "denied", reason: "department_required" };
        const match =
          clause.kind === "exact"
            ? clause.ids.includes(record.deptId)
            : record.deptPath && isLtreeDescendantOrEqual(record.deptPath, clause.path);
        return match
          ? { verdict: "allowed", reason: "department_match" }
          : { verdict: "denied", reason: "department_mismatch" };
      }
      case "self":
        if (record.createdByUserId === undefined && record.deptId !== undefined)
          return { verdict: "conditional", reason: "creator_required" };
        return record.createdByUserId === clause.userId
          ? { verdict: "allowed", reason: "creator_match" }
          : { verdict: "denied", reason: "creator_mismatch" };
      case "none":
        return { verdict: "denied", reason: "missing_anchor" };
    }
  }
  const rules = actor.dataScopes.map((rule) => ({
    roleId: rule.roleId,
    roleCode: rule.roleCode,
    dataScope: rule.dataScope,
    ...evaluate(resolveRule(actor, rule)),
  }));
  const verdict: DataScopeVerdict =
    actor.isSuperAdmin || rules.some((rule) => rule.verdict === "allowed")
      ? "allowed"
      : rules.some((rule) => rule.verdict === "conditional")
        ? "conditional"
        : "denied";
  return { rules, verdict };
}

function collectScope(actor: ScopeActor, context: string) {
  const ids = new Set<number>();
  let subtree: string | undefined;
  let self = false;
  let all = actor.isSuperAdmin;
  for (const rule of actor.dataScopes) {
    const clause = resolveRule(actor, rule);
    switch (clause.kind) {
      case "all":
        all = true;
        break;
      case "exact":
        for (const id of clause.ids) ids.add(id);
        break;
      case "subtree":
        subtree = clause.path;
        break;
      case "self":
        self = true;
        break;
      case "none":
        if (rule.dataScope === DATA_SCOPES.DEPT_AND_CHILD && actor.deptPath !== null)
          reportInvalidLtreePath(context, actor.deptPath, actor.userId);
        break;
    }
  }
  return { all, ids, subtree, self };
}

function scopePredicate(
  actor: ScopeActor,
  deptId: PgColumn,
  createdBy?: PgColumn,
  allowOwnDeptForSelf = false,
) {
  const { all, ids, subtree, self } = collectScope(actor, "buildDataScopeFilter");
  if (all) return undefined;
  if (self && allowOwnDeptForSelf && actor.deptId !== null) ids.add(actor.deptId);
  return (
    or(
      ids.size ? inArray(deptId, [...ids]) : undefined,
      subtree ? buildDeptSubtreeFilter(deptId, subtree) : undefined,
      self && createdBy ? eq(createdBy, actor.userId) : undefined,
    ) ?? sql`1 = 0`
  );
}

/** SELF 只匹配创建者。仅组织选择器允许显式保留本部门，不能用于授权 CUSTOM。 */
export function buildDepartmentScopeFilter(
  actor: ScopeActor,
  options: { allowOwnDeptForSelf?: boolean } = {},
) {
  return scopePredicate(actor, sysDepartments.id, undefined, options.allowOwnDeptForSelf);
}

export function buildDataScopeFilter(
  cols: DataScopeColumns,
  authz: AuthzSnapshot,
): SQL | undefined {
  return scopePredicate(authz, cols.deptId, cols.createdBy);
}

/**
 * Convenience combinator appending `buildDataScopeFilter` onto existing WHERE predicates.
 */
export function withDataScope(
  cols: DataScopeColumns,
  authz: AuthzSnapshot,
  ...predicates: Array<SQL | undefined>
): SQL | undefined {
  const scopeFilter = buildDataScopeFilter(cols, authz);
  const defined = [...predicates, scopeFilter].filter((item): item is SQL => item !== undefined);
  if (defined.length === 0) return undefined;
  if (defined.length === 1) return defined[0];
  return and(...defined);
}

/**
 * Filters Department IDs with at most one query for candidates that require an ltree lookup.
 * SELF grants no Department access unless the operation explicitly permits the actor's own Department.
 */
export async function filterDeptIdsInDataScope(
  db: DbSelectable,
  authz: AuthzSnapshot,
  targetDeptIds: readonly number[],
  options: { allowOwnDeptForSelf?: boolean } = {},
): Promise<Set<number>> {
  const { all, ids, self, subtree } = collectScope(authz, "filterDeptIdsInDataScope");
  if (all) return new Set(targetDeptIds);
  if (self && options.allowOwnDeptForSelf && authz.deptId !== null) ids.add(authz.deptId);
  const allowed = new Set(targetDeptIds.filter((id) => ids.has(id)));
  const pending = new Set(targetDeptIds.filter((id) => !ids.has(id)));
  if (pending.size && subtree) {
    const rows = await db
      .select({ id: sysDepartments.id })
      .from(sysDepartments)
      .where(
        and(
          inArray(sysDepartments.id, [...pending]),
          sql`${sysDepartments.path} <@ ${subtree}::ltree`,
        ),
      );
    for (const { id } of rows) allowed.add(id);
  }
  return allowed;
}

export async function isDeptInDataScope(
  db: DbSelectable,
  authz: AuthzSnapshot,
  targetDeptId: number,
  options?: { allowOwnDeptForSelf?: boolean },
): Promise<boolean> {
  return (await filterDeptIdsInDataScope(db, authz, [targetDeptId], options)).has(targetDeptId);
}
