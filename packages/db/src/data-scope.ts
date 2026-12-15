import {
  type AuthzSnapshot,
  DATA_SCOPES,
  isLtreeDescendantOrEqual,
  isValidLtreePath,
} from "@workspace/shared";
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

/**
 * Composes a type-safe Drizzle SQL filter enforcing five-level Data Scope (ADR-0004).
 *
 * Invariants:
 * - Super Admin or any active `ALL` Role -> `undefined` (unrestricted).
 * - Multiple active Roles -> logical OR union across all valid clauses.
 * - No active Roles, empty `CUSTOM` dept list, or abnormal null `deptId`/`deptPath` on dept-scoped
 *   Roles with no other valid clause -> Fail-Closed (`1 = 0`).
 * - Apply uniformly to both reads (`SELECT`) and mutations (`UPDATE` / `DELETE`).
 */
export function buildDataScopeFilter(
  cols: DataScopeColumns,
  authz: AuthzSnapshot,
): SQL | undefined {
  if (authz.isSuperAdmin) {
    return undefined;
  }

  if (authz.dataScopes.length === 0) {
    return sql`1 = 0`;
  }

  if (authz.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL)) {
    return undefined;
  }

  const exactDeptIds = new Set<number>();
  let includeDeptAndChild = false;
  let includeSelf = false;

  for (const rule of authz.dataScopes) {
    switch (rule.dataScope) {
      case DATA_SCOPES.CUSTOM:
        for (const deptId of rule.customDeptIds) {
          exactDeptIds.add(deptId);
        }
        break;
      case DATA_SCOPES.DEPT:
        if (authz.deptId !== null) {
          exactDeptIds.add(authz.deptId);
        }
        break;
      case DATA_SCOPES.DEPT_AND_CHILD:
        if (isValidLtreePath(authz.deptPath)) {
          includeDeptAndChild = true;
        } else if (authz.deptPath !== null) {
          reportInvalidLtreePath("buildDataScopeFilter", authz.deptPath, authz.userId);
        }
        break;
      case DATA_SCOPES.SELF:
        includeSelf = true;
        break;
      default:
        break;
    }
  }

  const clauses: SQL[] = [];

  if (exactDeptIds.size > 0) {
    clauses.push(inArray(cols.deptId, Array.from(exactDeptIds)));
  }

  if (includeDeptAndChild && authz.deptPath) {
    clauses.push(buildDeptSubtreeFilter(cols.deptId, authz.deptPath));
  }

  if (includeSelf) {
    clauses.push(eq(cols.createdBy, authz.userId));
  }

  if (clauses.length === 0) {
    return sql`1 = 0`;
  }

  if (clauses.length === 1) {
    return clauses[0];
  }

  return or(...clauses);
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
  if (authz.isSuperAdmin || authz.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL)) {
    return new Set(targetDeptIds);
  }
  if (targetDeptIds.length === 0) return new Set();

  const directIds = new Set<number>();
  for (const rule of authz.dataScopes) {
    if (rule.dataScope === DATA_SCOPES.CUSTOM) {
      for (const id of rule.customDeptIds) directIds.add(id);
    }
    if (
      authz.deptId !== null &&
      (rule.dataScope === DATA_SCOPES.DEPT ||
        (options.allowOwnDeptForSelf && rule.dataScope === DATA_SCOPES.SELF))
    ) {
      directIds.add(authz.deptId);
    }
  }

  const allowed = new Set(targetDeptIds.filter((id) => directIds.has(id)));
  const pending = new Set(targetDeptIds.filter((id) => !allowed.has(id)));
  const hasDeptAndChild = authz.dataScopes.some(
    (rule) => rule.dataScope === DATA_SCOPES.DEPT_AND_CHILD,
  );
  if (pending.size > 0 && hasDeptAndChild) {
    if (isValidLtreePath(authz.deptPath)) {
      const rows = await db
        .select({ id: sysDepartments.id })
        .from(sysDepartments)
        .where(
          and(
            inArray(sysDepartments.id, [...pending]),
            sql`${sysDepartments.path} <@ ${authz.deptPath}::ltree`,
          ),
        );
      for (const { id } of rows) allowed.add(id);
    } else if (authz.deptPath !== null) {
      reportInvalidLtreePath("filterDeptIdsInDataScope", authz.deptPath, authz.userId);
    }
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
