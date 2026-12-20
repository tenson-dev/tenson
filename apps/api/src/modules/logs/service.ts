import { type Database, escapeLikePattern, schema, matchesKeyword } from "@tenson/db";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias, type SelectedFields } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { normalizeIpAddress } from "../../lib/client-ip";
import { DomainError } from "../../lib/errors";
import { timestampRange } from "../../lib/timestamp";
import type {
  AuditLogDetailDto,
  AuditLogItemDto,
  auditLogExportQuerySchema,
  listAuditLogsResponseSchema,
  listAuditLogsQuerySchema,
  listLoginLogsQuerySchema,
  listLoginLogsResponseSchema,
  loginLogExportQuerySchema,
  LoginLogItemDto,
} from "./schema";

export type ListAuditLogsInput = Omit<
  z.infer<typeof listAuditLogsQuerySchema>,
  "impersonatedOnly"
> & {
  impersonatedOnly?: boolean;
  modulePrefix?: string;
  outcome?: "success" | "failure";
  actorKeyword?: string;
};
export type AuditLogExportFilters = z.output<typeof auditLogExportQuerySchema>;
export type ListLoginLogsInput = z.infer<typeof listLoginLogsQuerySchema> & {
  actorKeyword?: string;
};
export type LoginLogExportFilters = z.output<typeof loginLogExportQuerySchema>;

const { sysAuditLogs: audit, sysLoginLogs: login, sysUsers: users } = schema;
const actor = alias(users, "audit_actor_user");
const impersonator = alias(users, "audit_impersonator_user");

// List queries only need to know if a diff exists. Keep the payload exclusive to the detail query.
const auditSummary = {
  actorType: audit.actorType,
  interruptId: audit.interruptId,
  userId: audit.userId,
  userName: actor.name,
  username: actor.username,
  userArchived: sql<boolean>`${actor.deletedAt} IS NOT NULL`,
  impersonatedBy: audit.impersonatedBy,
  impersonatedByName: impersonator.name,
  impersonatedByUsername: impersonator.username,
  impersonatedByArchived: sql<boolean>`${impersonator.deletedAt} IS NOT NULL`,
  sessionId: audit.sessionId,
  apiKeyId: audit.apiKeyId,
  action: audit.action,
  method: audit.method,
  path: audit.path,
  durationMs: audit.durationMs,
  statusCode: audit.statusCode,
  ip: audit.ip,
  hasDiff: sql<boolean>`COALESCE(${audit.payload} ?| ARRAY['before', 'after'], false)`,
  createdAt: audit.createdAt,
};

export function createLogsService(db: Database) {
  function selectAuditLogs<T extends SelectedFields>(extraFields: T) {
    return db
      .select({ id: audit.id, ...extraFields })
      .from(audit)
      .leftJoin(actor, eq(audit.userId, actor.id))
      .leftJoin(impersonator, eq(audit.impersonatedBy, impersonator.id));
  }

  function selectLoginLogs<T extends SelectedFields>(extraFields: T) {
    return db
      .select({ id: login.id, ...extraFields })
      .from(login)
      .leftJoin(users, eq(login.userId, users.id));
  }

  function buildAuditWhere(input: Partial<ListAuditLogsInput>) {
    const userId = input.userId?.trim();
    const trimmedKeyword = input.keyword?.trim();
    const normalizedKeywordIp = trimmedKeyword ? normalizeIpAddress(trimmedKeyword) : "";
    const canonicalIpKeyword =
      normalizedKeywordIp && normalizedKeywordIp !== trimmedKeyword?.toLowerCase()
        ? normalizedKeywordIp
        : undefined;
    // Canonicalize valid inet/IPv6 strings so keyword searches match consistently across 0028/0029.
    const canonicalAuditIpSql = sql`CASE WHEN pg_input_is_valid(${audit.ip}::text, 'inet') THEN CASE WHEN (family(${audit.ip}::inet) = 4 AND masklen(${audit.ip}::inet) = 32) OR (family(${audit.ip}::inet) = 6 AND masklen(${audit.ip}::inet) = 128) THEN host(${audit.ip}::inet) ELSE text(${audit.ip}::inet) END ELSE ${audit.ip}::text END`;
    const primaryKeywordFilter = matchesKeyword(
      input.keyword,
      audit.action,
      audit.path,
      canonicalAuditIpSql,
      actor.username,
      actor.name,
      impersonator.username,
      impersonator.name,
    );
    const keywordFilter =
      canonicalIpKeyword && primaryKeywordFilter
        ? or(primaryKeywordFilter, matchesKeyword(canonicalIpKeyword, canonicalAuditIpSql))
        : primaryKeywordFilter;
    const trimmedModule = input.modulePrefix?.trim().replace(/:+$/, "");
    const moduleFilter = trimmedModule
      ? ilike(audit.action, `${escapeLikePattern(trimmedModule)}:%`)
      : undefined;
    const outcomeFilter =
      input.outcome === "success"
        ? lt(audit.statusCode, 400)
        : input.outcome === "failure"
          ? gte(audit.statusCode, 400)
          : undefined;
    const actorFilter = matchesKeyword(
      input.actorKeyword,
      audit.userId,
      actor.username,
      actor.name,
      impersonator.username,
      impersonator.name,
    );
    return and(
      keywordFilter,
      moduleFilter,
      matchesKeyword(input.action, audit.action),
      input.actorType ? eq(audit.actorType, input.actorType) : undefined,
      actorFilter,
      input.interruptId ? eq(audit.interruptId, input.interruptId) : undefined,
      userId ? eq(audit.userId, userId) : undefined,
      input.statusCode !== undefined ? eq(audit.statusCode, input.statusCode) : undefined,
      outcomeFilter,
      input.impersonatedOnly ? isNotNull(audit.impersonatedBy) : undefined,
      timestampRange(audit.createdAt, input),
    );
  }

  function buildLoginWhere(input: {
    keyword?: string;
    actorKeyword?: string;
    status?: "success" | "failure";
    startAt?: string;
    endAt?: string;
    endBefore?: string;
  }) {
    return and(
      matchesKeyword(input.keyword, login.username, login.ip, login.failReason, users.name),
      matchesKeyword(input.actorKeyword, login.userId, login.username, users.name),
      input.status ? eq(login.status, input.status) : undefined,
      timestampRange(login.createdAt, input),
    );
  }

  const loginSummary = {
    username: login.username,
    userId: login.userId,
    userName: users.name,
    userArchived: sql<boolean>`${users.deletedAt} IS NOT NULL`,
    status: login.status,
    failReason: login.failReason,
    ip: login.ip,
    userAgent: login.userAgent,
    createdAt: login.createdAt,
  };

  return {
    async listAuditLogs(
      input: ListAuditLogsInput,
    ): Promise<z.infer<typeof listAuditLogsResponseSchema>> {
      const whereClause = buildAuditWhere(input);
      const order = input.sortOrder === "asc" ? asc : desc;
      const matchingLogs = selectAuditLogs({}).where(whereClause).as("matching_audit_logs");
      const [total, rows] = await Promise.all([
        db.$count(matchingLogs),
        selectAuditLogs(auditSummary)
          .where(whereClause)
          .orderBy(order(audit[input.sortBy]), desc(audit.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async summarizeAuditLogs(input: ListAuditLogsInput) {
      const whereClause = buildAuditWhere(input);
      const order = input.sortOrder === "asc" ? asc : desc;
      const [counts, rows] = await Promise.all([
        db
          .select({
            total: sql<number>`count(*)::int`,
            success: sql<number>`count(*) FILTER (WHERE ${audit.statusCode} < 400)::int`,
            failure: sql<number>`count(*) FILTER (WHERE ${audit.statusCode} >= 400)::int`,
          })
          .from(audit)
          .leftJoin(actor, eq(audit.userId, actor.id))
          .leftJoin(impersonator, eq(audit.impersonatedBy, impersonator.id))
          .where(whereClause),
        selectAuditLogs(auditSummary)
          .where(whereClause)
          .orderBy(order(audit[input.sortBy]), desc(audit.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);
      const summary = counts[0] ?? { total: 0, success: 0, failure: 0 };
      return {
        items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
        total: Number(summary.total),
        page: input.page,
        pageSize: input.pageSize,
        summary: { success: Number(summary.success), failure: Number(summary.failure) },
      };
    },

    async countAuditLogsForExport(
      filters: AuditLogExportFilters,
      selectedIds?: readonly number[],
    ): Promise<number> {
      if (selectedIds && selectedIds.length === 0) return 0;
      const whereClause = and(
        buildAuditWhere({ ...filters, impersonatedOnly: filters.impersonatedOnly === "true" }),
        selectedIds ? inArray(audit.id, [...selectedIds]) : undefined,
      );
      const matchingLogs = selectAuditLogs({}).where(whereClause).as("matching_audit_export");
      return db.$count(matchingLogs);
    },

    async *iterateAuditLogExportBatches(
      filters: AuditLogExportFilters,
      options?: { readonly batchSize?: number; readonly selectedIds?: readonly number[] },
    ): AsyncGenerator<readonly AuditLogItemDto[]> {
      const batchSize = options?.batchSize ?? 500;
      const selectedIds = options?.selectedIds;
      if (selectedIds && selectedIds.length === 0) return;

      const baseWhere = and(
        buildAuditWhere({ ...filters, impersonatedOnly: filters.impersonatedOnly === "true" }),
        selectedIds ? inArray(audit.id, [...selectedIds]) : undefined,
      );
      const ascending = filters.sortOrder === "asc";
      let cursorId: number | undefined;

      while (true) {
        const cursorFilter: SQL | undefined =
          cursorId === undefined
            ? undefined
            : ascending
              ? gt(audit.id, cursorId)
              : lt(audit.id, cursorId);
        const rows = await selectAuditLogs(auditSummary)
          .where(and(baseWhere, cursorFilter))
          .orderBy(ascending ? asc(audit.id) : desc(audit.id))
          .limit(batchSize);
        if (rows.length === 0) break;
        cursorId = rows[rows.length - 1]!.id;
        yield rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
        if (rows.length < batchSize) break;
      }
    },

    async getAuditLogById(id: number): Promise<AuditLogDetailDto> {
      const [row] = await selectAuditLogs({ ...auditSummary, payload: audit.payload })
        .where(eq(audit.id, id))
        .limit(1);

      if (!row) {
        throw DomainError.notFound("errors.auditLogNotFound");
      }

      return { ...row, createdAt: row.createdAt.toISOString() };
    },

    async listLoginLogs(
      input: ListLoginLogsInput,
    ): Promise<z.infer<typeof listLoginLogsResponseSchema>> {
      const whereClause = buildLoginWhere(input);
      const order = input.sortOrder === "asc" ? asc : desc;
      const matchingLogs = selectLoginLogs({}).where(whereClause).as("matching_login_logs");
      const [total, rows] = await Promise.all([
        db.$count(matchingLogs),
        selectLoginLogs(loginSummary)
          .where(whereClause)
          .orderBy(order(login[input.sortBy]), desc(login.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) => ({
          ...row,
          status: row.status === "failure" ? "failure" : "success",
          createdAt: row.createdAt.toISOString(),
        })),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async summarizeLoginLogs(input: ListLoginLogsInput) {
      const whereClause = buildLoginWhere(input);
      const order = input.sortOrder === "asc" ? asc : desc;
      const [counts, rows] = await Promise.all([
        db
          .select({
            total: sql<number>`count(*)::int`,
            success: sql<number>`count(*) FILTER (WHERE ${login.status} = 'success')::int`,
            failure: sql<number>`count(*) FILTER (WHERE ${login.status} = 'failure')::int`,
          })
          .from(login)
          .leftJoin(users, eq(login.userId, users.id))
          .where(whereClause),
        selectLoginLogs(loginSummary)
          .where(whereClause)
          .orderBy(order(login[input.sortBy]), desc(login.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);
      const summary = counts[0] ?? { total: 0, success: 0, failure: 0 };
      return {
        items: rows.map((row) => ({
          ...row,
          status: (row.status === "failure" ? "failure" : "success") as "success" | "failure",
          createdAt: row.createdAt.toISOString(),
        })),
        total: Number(summary.total),
        page: input.page,
        pageSize: input.pageSize,
        summary: { success: Number(summary.success), failure: Number(summary.failure) },
      };
    },

    async countLoginLogsForExport(
      filters: LoginLogExportFilters,
      selectedIds?: readonly number[],
    ): Promise<number> {
      if (selectedIds && selectedIds.length === 0) return 0;
      const whereClause = and(
        buildLoginWhere(filters),
        selectedIds ? inArray(login.id, [...selectedIds]) : undefined,
      );
      const matchingLogs = selectLoginLogs({}).where(whereClause).as("matching_login_export");
      return db.$count(matchingLogs);
    },

    async *iterateLoginLogExportBatches(
      filters: LoginLogExportFilters,
      options?: { readonly batchSize?: number; readonly selectedIds?: readonly number[] },
    ): AsyncGenerator<readonly LoginLogItemDto[]> {
      const batchSize = options?.batchSize ?? 500;
      const selectedIds = options?.selectedIds;
      if (selectedIds && selectedIds.length === 0) return;

      const baseWhere = and(
        buildLoginWhere(filters),
        selectedIds ? inArray(login.id, [...selectedIds]) : undefined,
      );
      const ascending = filters.sortOrder === "asc";
      let cursorId: number | undefined;

      while (true) {
        const cursorFilter: SQL | undefined =
          cursorId === undefined
            ? undefined
            : ascending
              ? gt(login.id, cursorId)
              : lt(login.id, cursorId);
        const rows = await selectLoginLogs(loginSummary)
          .where(and(baseWhere, cursorFilter))
          .orderBy(ascending ? asc(login.id) : desc(login.id))
          .limit(batchSize);
        if (rows.length === 0) break;
        cursorId = rows[rows.length - 1]!.id;
        yield rows.map((row) => ({
          ...row,
          status: row.status === "failure" ? "failure" : "success",
          createdAt: row.createdAt.toISOString(),
        }));
        if (rows.length < batchSize) break;
      }
    },
  };
}

export type LogsService = ReturnType<typeof createLogsService>;
