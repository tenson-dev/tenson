import {
  buildDataScopeFilter,
  type Database,
  type DbSelectable,
  type FieldCryptoKeyRing,
  resolveDeptSubtreeFilter,
  schema,
  toContainsLikePattern,
  USER_DATA_SCOPE_COLS,
} from "@workspace/db";
import { type AuthzSnapshot, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import type { StoredRegionalPreferences } from "@workspace/shared/i18n";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  gt,
  ilike,
  inArray,
  isNull,
  lte,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { createUserPhoneField, type UserItemDto } from "./schema";

export const DEFAULT_USER_EXPORT_BATCH_SIZE = 1_000;

export interface UserFilterInput {
  keyword?: string;
  phone?: string;
  deptId?: number;
  status?: "active" | "disabled";
  startAt?: string;
  endAt?: string;
  sortBy: "createdAt" | "name" | "username";
  sortOrder: "asc" | "desc";
}

export interface ListUsersInput extends UserFilterInput {
  page: number;
  pageSize: number;
}

export interface RawUserRecord {
  readonly id: string;
  readonly username: string | null;
  readonly name: string;
  readonly email: string;
  readonly phoneEncrypted: string | null;
  readonly deptId: number | null;
  readonly deptName: string | null;
  readonly deptPath?: string | null;
  readonly banned: boolean | null;
  readonly banReason: string | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const userListFields = {
  id: schema.sysUsers.id,
  username: schema.sysUsers.username,
  name: schema.sysUsers.name,
  email: schema.sysUsers.email,
  phoneEncrypted: schema.sysUsers.phoneEncrypted,
  deptId: schema.sysUsers.deptId,
  deptName: schema.sysDepartments.name,
  banned: schema.sysUsers.banned,
  banReason: schema.sysUsers.banReason,
  createdBy: schema.sysUsers.createdBy,
  createdAt: schema.sysUsers.createdAt,
  updatedAt: schema.sysUsers.updatedAt,
};

/**
 * Read-only User query & export batching repository decoupled from Session writes so both
 * HTTP User routes and background Export Job definitions share identical Data Scope filtering,
 * keyset cursor pagination, and encrypted phone masking without SessionGovernance dependencies.
 */
export function createUserQueryRepo(db: Database, fieldCryptoKeyRing: FieldCryptoKeyRing) {
  const phoneField = createUserPhoneField(fieldCryptoKeyRing);

  function selectUsers() {
    return db
      .select(userListFields)
      .from(schema.sysUsers)
      .leftJoin(schema.sysDepartments, eq(schema.sysUsers.deptId, schema.sysDepartments.id));
  }

  async function hydrateUsers(
    rows: readonly RawUserRecord[],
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

    const rolesByUser = Map.groupBy(roleRows, (row) => row.userId);

    return rows.map((row) => {
      const assignedRoles = (rolesByUser.get(row.id) ?? []).map((entry) => ({
        id: entry.roleId,
        code: entry.roleCode,
        name: entry.roleName,
      }));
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

  async function findRawUserById(
    id: string,
    source: DbSelectable = db,
    options: { lockForUpdate?: boolean; actor?: AuthzSnapshot } = {},
  ): Promise<(RawUserRecord & StoredRegionalPreferences & { readonly inScope: boolean }) | null> {
    const scopeFilter = options.actor
      ? buildDataScopeFilter(USER_DATA_SCOPE_COLS, options.actor)
      : undefined;
    const baseQuery = source
      .select({
        ...userListFields,
        locale: schema.sysUsers.locale,
        timezone: schema.sysUsers.timezone,
        deptPath: schema.sysDepartments.path,
        inScope: scopeFilter ? sql<boolean>`COALESCE((${scopeFilter}), false)` : sql<boolean>`true`,
      })
      .from(schema.sysUsers)
      .leftJoin(schema.sysDepartments, eq(schema.sysUsers.deptId, schema.sysDepartments.id))
      .where(eq(schema.sysUsers.id, id))
      .limit(1);

    const rows = options.lockForUpdate
      ? await baseQuery.for("update", { of: schema.sysUsers })
      : await baseQuery;
    const row = rows[0];
    if (!row) return null;
    return { ...row, inScope: Boolean(row.inScope) };
  }

  async function resolveUserFilterQuery(
    input: UserFilterInput,
    actor: AuthzSnapshot,
  ): Promise<{ empty: true } | { empty: false; whereClause: SQL | undefined; orderExpr: SQL }> {
    const conditions: SQL[] = [];

    const scopeFilter = buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor);
    if (scopeFilter) {
      conditions.push(scopeFilter);
    }

    if (input.deptId !== undefined) {
      const deptFilter = await resolveDeptSubtreeFilter(db, schema.sysUsers.deptId, input.deptId);
      if (!deptFilter) {
        return { empty: true };
      }
      conditions.push(deptFilter);
    }

    if (input.phone && input.phone.trim().length > 0) {
      const phoneHash = phoneField.blindIndex(input.phone);
      if (!phoneHash) {
        return { empty: true };
      }
      conditions.push(eq(schema.sysUsers.phoneHash, phoneHash));
    }

    if (input.keyword && input.keyword.trim().length > 0) {
      const trimmedKeyword = input.keyword.trim();
      const pattern = toContainsLikePattern(trimmedKeyword);
      const keywordBranches: SQL[] = [
        ilike(schema.sysUsers.username, pattern),
        ilike(schema.sysUsers.name, pattern),
        ilike(schema.sysUsers.email, pattern),
      ];
      const keywordPhoneHash = phoneField.blindIndex(trimmedKeyword);
      if (keywordPhoneHash) {
        keywordBranches.push(eq(schema.sysUsers.phoneHash, keywordPhoneHash));
      }
      const keywordCond = or(...keywordBranches);
      if (keywordCond) {
        conditions.push(keywordCond);
      }
    }

    if (input.status === "disabled") {
      conditions.push(eq(schema.sysUsers.banned, true));
    } else if (input.status === "active") {
      const activeCond = or(eq(schema.sysUsers.banned, false), isNull(schema.sysUsers.banned));
      if (activeCond) {
        conditions.push(activeCond);
      }
    }

    if (input.startAt) {
      conditions.push(gte(schema.sysUsers.createdAt, new Date(input.startAt)));
    }
    if (input.endAt) {
      conditions.push(lte(schema.sysUsers.createdAt, new Date(input.endAt)));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const sortColumn =
      input.sortBy === "name"
        ? schema.sysUsers.name
        : input.sortBy === "username"
          ? schema.sysUsers.username
          : schema.sysUsers.createdAt;
    const orderExpr = input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);

    return { empty: false, whereClause, orderExpr };
  }

  return {
    phoneField,
    hydrateUsers,
    findRawUserById,

    async list(input: ListUsersInput, actor: AuthzSnapshot) {
      const resolved = await resolveUserFilterQuery(input, actor);
      if (resolved.empty) {
        return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
      }

      const { whereClause, orderExpr } = resolved;

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysUsers).where(whereClause),
        selectUsers()
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.sysUsers.id))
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

    async countForExport(input: UserFilterInput, actor: AuthzSnapshot): Promise<number> {
      const resolved = await resolveUserFilterQuery(input, actor);
      if (resolved.empty) {
        return 0;
      }
      const [totalResult] = await db
        .select({ total: count() })
        .from(schema.sysUsers)
        .where(resolved.whereClause);
      return Number(totalResult?.total ?? 0);
    },

    async *iterateExportBatches(
      input: UserFilterInput,
      actor: AuthzSnapshot,
      options: { batchSize?: number } = {},
    ): AsyncGenerator<readonly UserItemDto[]> {
      const resolved = await resolveUserFilterQuery(input, actor);
      if (resolved.empty) {
        return;
      }

      const batchSize = Math.max(
        1,
        Math.min(options.batchSize ?? DEFAULT_USER_EXPORT_BATCH_SIZE, 2000),
      );
      const { whereClause, orderExpr } = resolved;
      const useKeyset = input.sortBy === "createdAt" || input.sortBy === "name";
      let cursor: { sortValue: Date | string; id: string } | null = null;
      let offset = 0;

      const fetchBatch = async (batchWhere: SQL | undefined, batchOffset: number | null) => {
        const query = selectUsers()
          .where(batchWhere)
          .orderBy(orderExpr, asc(schema.sysUsers.id))
          .limit(batchSize);

        return batchOffset === null ? query : query.offset(batchOffset);
      };

      while (true) {
        let batchWhere: SQL | undefined = whereClause;
        if (useKeyset && cursor !== null) {
          const cursorCond: SQL | undefined =
            input.sortBy === "name"
              ? or(
                  input.sortOrder === "asc"
                    ? gt(schema.sysUsers.name, cursor.sortValue as string)
                    : lt(schema.sysUsers.name, cursor.sortValue as string),
                  and(
                    eq(schema.sysUsers.name, cursor.sortValue as string),
                    gt(schema.sysUsers.id, cursor.id),
                  ),
                )
              : or(
                  input.sortOrder === "asc"
                    ? gt(schema.sysUsers.createdAt, cursor.sortValue as Date)
                    : lt(schema.sysUsers.createdAt, cursor.sortValue as Date),
                  and(
                    eq(schema.sysUsers.createdAt, cursor.sortValue as Date),
                    gt(schema.sysUsers.id, cursor.id),
                  ),
                );
          batchWhere = whereClause ? and(whereClause, cursorCond) : cursorCond;
        }

        const rows = await fetchBatch(batchWhere, useKeyset ? null : offset);

        if (rows.length === 0) {
          break;
        }

        yield await hydrateUsers(rows);

        if (useKeyset) {
          const last = rows[rows.length - 1]!;
          cursor = {
            sortValue: input.sortBy === "name" ? last.name : last.createdAt,
            id: last.id,
          };
        } else {
          offset += rows.length;
        }

        if (rows.length < batchSize) {
          break;
        }
      }
    },
  };
}

export type UserQueryRepo = ReturnType<typeof createUserQueryRepo>;
