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
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  gt,
  ilike,
  isNull,
  lte,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { SelectedFields } from "drizzle-orm/pg-core";

import { timestampParam } from "../../lib/timestamp";
import { loadAssignedRoles, userRecordFields } from "../authz/service";
import { createUserPhoneField, type UserItemDto } from "./schema";

export const DEFAULT_USER_EXPORT_BATCH_SIZE = 1_000;

export interface UserFilterInput {
  keyword?: string;
  phone?: string;
  deptId?: number;
  status?: "active" | "disabled";
  startAt?: string;
  endAt?: string;
  endBefore?: string;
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
  readonly banned: boolean;
  readonly banReason: string | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * Read-only User query & export batching repository decoupled from Session writes so both
 * HTTP User routes and background Export Job definitions share identical Data Scope filtering,
 * keyset cursor pagination, and encrypted phone masking without SessionGovernance dependencies.
 */
export function createUserQueryRepo(db: Database, fieldCryptoKeyRing: FieldCryptoKeyRing) {
  const phoneField = createUserPhoneField(fieldCryptoKeyRing);

  function selectUsers<T extends SelectedFields>(fields: T) {
    return db
      .select(fields)
      .from(schema.sysUsers)
      .leftJoin(schema.sysDepartments, eq(schema.sysUsers.deptId, schema.sysDepartments.id));
  }

  async function hydrateUsers(
    rows: readonly RawUserRecord[],
    source: DbSelectable = db,
  ): Promise<UserItemDto[]> {
    if (rows.length === 0) return [];
    const userIds = rows.map((row) => row.id);

    const rolesByUser = Map.groupBy(await loadAssignedRoles(source, userIds), (row) => row.userId);
    return rows.map((row) => toUserDto(row, rolesByUser.get(row.id) ?? []));
  }

  function toUserDto(
    row: RawUserRecord,
    assignedRoles: readonly { id: number; code: string; name: string }[],
  ): UserItemDto {
    return {
      id: row.id,
      username: row.username,
      name: row.name,
      email: row.email,
      phoneMasked: phoneField.maskFromCiphertext(row.phoneEncrypted, { userId: row.id }),
      deptId: row.deptId,
      deptName: row.deptName,
      banned: row.banned,
      banReason: row.banReason,
      isSuperAdmin: assignedRoles.some((role) => role.code === SUPER_ADMIN_ROLE_CODE),
      roleIds: assignedRoles.map((role) => role.id).sort((a, b) => a - b),
      roleNames: assignedRoles.map((role) => role.name),
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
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
      conditions.push(gte(schema.sysUsers.createdAt, timestampParam(input.startAt)));
    }
    if (input.endAt) {
      conditions.push(lte(schema.sysUsers.createdAt, timestampParam(input.endAt)));
    }
    if (input.endBefore) {
      conditions.push(lt(schema.sysUsers.createdAt, timestampParam(input.endBefore)));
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
    toUserDto,

    async list(input: ListUsersInput, actor: AuthzSnapshot) {
      const resolved = await resolveUserFilterQuery(input, actor);
      if (resolved.empty) {
        return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
      }

      const { whereClause, orderExpr } = resolved;

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysUsers).where(whereClause),
        selectUsers(userRecordFields)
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
      // Keep the exact PostgreSQL sort key separate from the millisecond Date used by the DTO.
      // A rounded cursor repeats rows in ascending order and skips them in descending order.
      const fields = {
        ...userRecordFields,
        cursorValue:
          input.sortBy === "createdAt"
            ? sql<string>`${schema.sysUsers.createdAt}::text`
            : schema.sysUsers[input.sortBy],
      };
      let afterCursor: SQL | undefined;
      let offset = 0;

      while (true) {
        const query = selectUsers(fields)
          .where(and(whereClause, afterCursor))
          .orderBy(orderExpr, asc(schema.sysUsers.id))
          .limit(batchSize);
        const rows = await (input.sortBy === "username" ? query.offset(offset) : query);

        if (rows.length === 0) {
          break;
        }

        yield await hydrateUsers(rows);

        if (rows.length < batchSize) {
          break;
        }
        if (input.sortBy === "username") {
          offset += rows.length;
          continue;
        }

        const last = rows[rows.length - 1]!;
        const column = schema.sysUsers[input.sortBy];
        const value =
          input.sortBy === "createdAt"
            ? timestampParam(last.cursorValue)
            : sql`${last.cursorValue}`;
        const compare = input.sortOrder === "asc" ? gt : lt;
        afterCursor = or(
          compare(column, value),
          and(eq(column, value), gt(schema.sysUsers.id, last.id)),
        );
      }
    },
  };
}

export type UserQueryRepo = ReturnType<typeof createUserQueryRepo>;
