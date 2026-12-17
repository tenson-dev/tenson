import {
  buildDataScopeFilter,
  type Database,
  type DbSelectable,
  type FieldCryptoKeyRing,
  resolveDeptSubtreeFilter,
  schema,
  matchesKeyword,
  USER_DATA_SCOPE_COLS,
} from "@workspace/db";
import { type AuthzSnapshot, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { SelectedFields } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { timestampParam, timestampRange } from "../../lib/timestamp";
import { loadAssignedRoles } from "../authz/bindings";
import { type loadUserRecord, userRecordFields } from "../authz/service";
import {
  createUserPhoneField,
  isInternationalPhoneNumber,
  type UserItemDto,
  type userExportQuerySchema,
  type userListQuerySchema,
} from "./schema";

export const DEFAULT_USER_EXPORT_BATCH_SIZE = 1_000;

export type UserFilterInput = z.infer<typeof userExportQuerySchema>;
export type ListUsersInput = z.infer<typeof userListQuerySchema>;

type UserRecord = Awaited<ReturnType<typeof loadUserRecord>>;
export type RawUserRecord = Readonly<
  Pick<UserRecord, keyof typeof userRecordFields> & Partial<Pick<UserRecord, "deptPath">>
>;

type SearchRow = RawUserRecord & { textMatch: boolean };
interface UserFilter {
  whereClause: SQL | undefined;
  orderExpr: SQL;
  textMatch: SQL<boolean>;
  matchesPhone?: (row: SearchRow) => boolean;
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
    assignedRoles: readonly Pick<schema.RoleRow, "id" | "code" | "name">[],
  ): UserItemDto {
    return {
      id: row.id,
      username: row.username,
      name: row.name,
      email: row.email,
      phoneMasked: phoneField.maskFromCiphertext(row.id, row.phoneEncrypted),
      deptId: row.deptId,
      deptName: row.deptName,
      banned: row.banned,
      serviceAccount: row.serviceAccount,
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
    selectedIds?: readonly string[],
  ): Promise<UserFilter | undefined> {
    const conditions: SQL[] = [isNull(schema.sysUsers.deletedAt)];

    const scopeFilter = buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor);
    if (scopeFilter) {
      conditions.push(scopeFilter);
    }

    if (selectedIds) {
      conditions.push(inArray(schema.sysUsers.id, selectedIds));
    }

    if (input.deptId !== undefined) {
      const deptFilter = await resolveDeptSubtreeFilter(db, schema.sysUsers.deptId, input.deptId);
      if (!deptFilter) return undefined;
      conditions.push(deptFilter);
    }

    const phone = input.phone === undefined ? undefined : phoneField.lookup(input.phone);
    const keyword = input.keyword;
    const keywordPhone =
      keyword && isInternationalPhoneNumber(keyword) ? phoneField.lookup(keyword) : undefined;
    const keywordText = matchesKeyword(
      keyword,
      schema.sysUsers.username,
      schema.sysUsers.name,
      schema.sysUsers.email,
    );
    const whereClause = and(
      ...conditions,
      phone ? inArray(schema.sysUsers.phoneHash, phone.candidates) : undefined,
      or(
        keywordText,
        keywordPhone ? inArray(schema.sysUsers.phoneHash, keywordPhone.candidates) : undefined,
      ),
      input.status ? eq(schema.sysUsers.banned, input.status === "disabled") : undefined,
      timestampRange(schema.sysUsers.createdAt, input),
      timestampRange(schema.sysUsers.bannedAt, {
        startAt: input.bannedSince,
        endAt: input.bannedThrough,
      }),
    );
    const sortColumn = schema.sysUsers[input.sortBy];
    const orderExpr = input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);

    return {
      whereClause,
      orderExpr,
      // SQL supplies the textual side of the OR using PostgreSQL's matching and collation rules.
      textMatch: keywordPhone ? sql<boolean>`coalesce(${keywordText}, false)` : sql<boolean>`false`,
      matchesPhone:
        phone || keywordPhone
          ? (row) =>
              (!phone || phone.matches(row.id, row.phoneEncrypted)) &&
              (!keywordPhone || row.textMatch || keywordPhone.matches(row.id, row.phoneEncrypted))
          : undefined,
    };
  }

  async function* scanMatchingUsers(
    input: UserFilterInput,
    { whereClause, orderExpr, textMatch, matchesPhone }: UserFilter,
    batchSize: number,
  ): AsyncGenerator<readonly RawUserRecord[]> {
    // The database cursor follows every candidate, even when an entire batch collides.
    // Preserve PostgreSQL's timestamp precision rather than using the DTO's millisecond Date.
    const fields = {
      ...userRecordFields,
      textMatch,
      cursorValue:
        input.sortBy === "createdAt"
          ? sql<string>`${schema.sysUsers.createdAt}::text`
          : schema.sysUsers[input.sortBy],
    };
    let afterCursor: SQL | undefined;

    while (true) {
      const rows = await selectUsers(fields)
        .where(and(whereClause, afterCursor))
        .orderBy(orderExpr, asc(schema.sysUsers.id))
        .limit(batchSize);

      const matches = matchesPhone ? rows.filter(matchesPhone) : rows;
      if (matches.length) yield matches;
      if (rows.length < batchSize) return;

      const last = rows[rows.length - 1]!;
      const column = schema.sysUsers[input.sortBy];
      const value =
        input.sortBy === "createdAt" ? timestampParam(last.cursorValue) : sql`${last.cursorValue}`;
      const compare = input.sortOrder === "asc" ? gt : lt;
      afterCursor = or(
        compare(column, value),
        and(eq(column, value), gt(schema.sysUsers.id, last.id)),
      );
    }
  }

  return {
    phoneField,
    hydrateUsers,
    toUserDto,

    async list(input: ListUsersInput, actor: AuthzSnapshot) {
      const resolved = await resolveUserFilterQuery(input, actor);
      if (!resolved) {
        return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
      }

      const { whereClause, orderExpr } = resolved;
      const offset = (input.page - 1) * input.pageSize;
      if (resolved.matchesPhone) {
        const rows: RawUserRecord[] = [];
        let total = 0;
        for await (const batch of scanMatchingUsers(
          input,
          resolved,
          DEFAULT_USER_EXPORT_BATCH_SIZE,
        )) {
          const from = Math.max(0, offset - total);
          const to = Math.max(0, offset + input.pageSize - total);
          rows.push(...batch.slice(from, to));
          total += batch.length;
        }
        return {
          items: await hydrateUsers(rows),
          total,
          page: input.page,
          pageSize: input.pageSize,
        };
      }

      const [total, rows] = await Promise.all([
        db.$count(schema.sysUsers, whereClause),
        selectUsers(userRecordFields)
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.sysUsers.id))
          .limit(input.pageSize)
          .offset(offset),
      ]);

      return {
        items: await hydrateUsers(rows),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async countForExport(
      input: UserFilterInput,
      actor: AuthzSnapshot,
      selectedIds?: readonly string[],
    ): Promise<number> {
      const resolved = await resolveUserFilterQuery(input, actor, selectedIds);
      if (!resolved) return 0;
      if (!resolved.matchesPhone) return db.$count(schema.sysUsers, resolved.whereClause);
      let total = 0;
      for await (const batch of scanMatchingUsers(
        input,
        resolved,
        DEFAULT_USER_EXPORT_BATCH_SIZE,
      )) {
        total += batch.length;
      }
      return total;
    },

    async *iterateExportBatches(
      input: UserFilterInput,
      actor: AuthzSnapshot,
      options: { batchSize?: number; selectedIds?: readonly string[] } = {},
    ): AsyncGenerator<readonly UserItemDto[]> {
      const resolved = await resolveUserFilterQuery(input, actor, options.selectedIds);
      if (!resolved) return;

      const batchSize = Math.max(
        1,
        Math.min(options.batchSize ?? DEFAULT_USER_EXPORT_BATCH_SIZE, 2000),
      );
      for await (const rows of scanMatchingUsers(input, resolved, batchSize)) {
        yield await hydrateUsers(rows);
      }
    },
  };
}

export type UserQueryRepo = ReturnType<typeof createUserQueryRepo>;
