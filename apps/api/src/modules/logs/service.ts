import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import { and, asc, desc, eq, ilike, isNotNull, or, sql } from "drizzle-orm";
import { alias, type SelectedFields } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { timestampRange } from "../../lib/timestamp";
import type {
  AuditLogDetailDto,
  AuditLogItemDto,
  listAuditLogsQuerySchema,
  listLoginLogsQuerySchema,
  LoginLogItemDto,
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
  impersonatedBy: audit.impersonatedBy,
  impersonatedByName: impersonator.name,
  impersonatedByUsername: impersonator.username,
  sessionId: audit.sessionId,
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
    async listAuditLogs(input: ListAuditLogsInput): Promise<{
      items: AuditLogItemDto[];
      total: number;
      page: number;
      pageSize: number;
    }> {
      const pattern = input.keyword?.trim() && toContainsLikePattern(input.keyword);
      const userId = input.userId?.trim();
      const whereClause = and(
        pattern
          ? or(
              ilike(audit.action, pattern),
              ilike(audit.path, pattern),
              sql`host(${audit.ip}) ILIKE ${pattern}`,
              ilike(actor.username, pattern),
              ilike(actor.name, pattern),
              ilike(impersonator.username, pattern),
              ilike(impersonator.name, pattern),
            )
          : undefined,
        input.action?.trim() ? ilike(audit.action, toContainsLikePattern(input.action)) : undefined,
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

    async listLoginLogs(input: ListLoginLogsInput): Promise<{
      items: LoginLogItemDto[];
      total: number;
      page: number;
      pageSize: number;
    }> {
      const pattern = input.keyword?.trim() && toContainsLikePattern(input.keyword);
      const whereClause = and(
        pattern
          ? or(
              ilike(login.username, pattern),
              ilike(login.ip, pattern),
              ilike(login.failReason, pattern),
              ilike(users.name, pattern),
            )
          : undefined,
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
