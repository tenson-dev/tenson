import { type Database, schema, matchesKeyword } from "@workspace/db";
import { and, asc, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { alias, type SelectedFields } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { normalizeIpAddress } from "../../lib/client-ip";
import { DomainError } from "../../lib/errors";
import { timestampRange } from "../../lib/timestamp";
import type {
  AuditLogDetailDto,
  listAuditLogsResponseSchema,
  listAuditLogsQuerySchema,
  listLoginLogsQuerySchema,
  listLoginLogsResponseSchema,
} from "./schema";

export type ListAuditLogsInput = Omit<
  z.infer<typeof listAuditLogsQuerySchema>,
  "impersonatedOnly"
> & {
  impersonatedOnly?: boolean;
};
export type ListLoginLogsInput = z.infer<typeof listLoginLogsQuerySchema>;

const { sysAuditLogs: audit, sysLoginLogs: login, sysUsers: users } = schema;
const actor = alias(users, "audit_actor_user");
const impersonator = alias(users, "audit_impersonator_user");

// List queries only need to know if a diff exists. Keep the payload exclusive to the detail query.
const auditSummary = {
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

  return {
    async listAuditLogs(
      input: ListAuditLogsInput,
    ): Promise<z.infer<typeof listAuditLogsResponseSchema>> {
      const userId = input.userId?.trim();
      const trimmedKeyword = input.keyword?.trim();
      const normalizedKeywordIp = trimmedKeyword ? normalizeIpAddress(trimmedKeyword) : "";
      const canonicalIpKeyword =
        normalizedKeywordIp && normalizedKeywordIp !== trimmedKeyword?.toLowerCase()
          ? normalizedKeywordIp
          : undefined;
      // Canonicalize valid inet/IPv6 strings (RFC 5952 compression + stripping full /32 and /128
      // host masks while preserving non-host CIDRs such as 192.0.2.61/24 and 2001:db8::/32) so
      // keyword searches return identical records across 0028 (inet) and 0029 (text).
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
      const whereClause = and(
        keywordFilter,
        matchesKeyword(input.action, audit.action),
        userId ? eq(audit.userId, userId) : undefined,
        input.statusCode !== undefined ? eq(audit.statusCode, input.statusCode) : undefined,
        input.impersonatedOnly ? isNotNull(audit.impersonatedBy) : undefined,
        timestampRange(audit.createdAt, input),
      );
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
      const whereClause = and(
        matchesKeyword(input.keyword, login.username, login.ip, login.failReason, users.name),
        input.status ? eq(login.status, input.status) : undefined,
        timestampRange(login.createdAt, input),
      );
      const order = input.sortOrder === "asc" ? asc : desc;
      const matchingLogs = selectLoginLogs({}).where(whereClause).as("matching_login_logs");
      const [total, rows] = await Promise.all([
        db.$count(matchingLogs),
        selectLoginLogs({
          username: login.username,
          userId: login.userId,
          userName: users.name,
          userArchived: sql<boolean>`${users.deletedAt} IS NOT NULL`,
          status: login.status,
          failReason: login.failReason,
          ip: login.ip,
          userAgent: login.userAgent,
          createdAt: login.createdAt,
        })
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
  };
}

export type LogsService = ReturnType<typeof createLogsService>;
