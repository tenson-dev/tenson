import { type AuditLogPayload, type Database, schema, toContainsLikePattern } from "@workspace/db";
import { and, asc, desc, eq, gte, ilike, isNotNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { DomainError } from "../../lib/errors";
import { timestampParam } from "../../lib/timestamp";
import type { AuditLogDetailDto, AuditLogItemDto, LoginLogItemDto } from "./schema";

export interface ListAuditLogsInput {
  page: number;
  pageSize: number;
  keyword?: string;
  action?: string;
  userId?: string;
  statusCode?: number;
  impersonatedOnly?: boolean;
  startAt?: string;
  endAt?: string;
  endBefore?: string;
  sortBy: "createdAt" | "durationMs" | "statusCode";
  sortOrder: "asc" | "desc";
}

export interface ListLoginLogsInput {
  page: number;
  pageSize: number;
  keyword?: string;
  status?: "success" | "failure";
  startAt?: string;
  endAt?: string;
  endBefore?: string;
  sortBy: "createdAt" | "status";
  sortOrder: "asc" | "desc";
}

function hasAuditDiff(payload: AuditLogPayload | null): boolean {
  if (!payload || typeof payload !== "object") return false;
  return "before" in payload || "after" in payload;
}

export function createLogsService(db: Database) {
  const actorUser = alias(schema.sysUsers, "audit_actor_user");
  const impersonatorUser = alias(schema.sysUsers, "audit_impersonator_user");

  return {
    async listAuditLogs(input: ListAuditLogsInput): Promise<{
      items: AuditLogItemDto[];
      total: number;
      page: number;
      pageSize: number;
    }> {
      const conditions: SQL[] = [];

      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
        const keywordCond = or(
          ilike(schema.sysAuditLogs.action, pattern),
          ilike(schema.sysAuditLogs.path, pattern),
          sql`host(${schema.sysAuditLogs.ip}) ILIKE ${pattern}`,
          ilike(actorUser.username, pattern),
          ilike(actorUser.name, pattern),
          ilike(impersonatorUser.username, pattern),
          ilike(impersonatorUser.name, pattern),
        );
        if (keywordCond) conditions.push(keywordCond);
      }

      if (input.action && input.action.trim().length > 0) {
        conditions.push(ilike(schema.sysAuditLogs.action, toContainsLikePattern(input.action)));
      }

      if (input.userId && input.userId.trim().length > 0) {
        conditions.push(eq(schema.sysAuditLogs.userId, input.userId.trim()));
      }

      if (input.statusCode !== undefined) {
        conditions.push(eq(schema.sysAuditLogs.statusCode, input.statusCode));
      }

      if (input.impersonatedOnly) {
        conditions.push(isNotNull(schema.sysAuditLogs.impersonatedBy));
      }

      if (input.startAt) {
        conditions.push(gte(schema.sysAuditLogs.createdAt, timestampParam(input.startAt)));
      }

      if (input.endAt) {
        conditions.push(lte(schema.sysAuditLogs.createdAt, timestampParam(input.endAt)));
      }
      if (input.endBefore) {
        conditions.push(lt(schema.sysAuditLogs.createdAt, timestampParam(input.endBefore)));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumn =
        input.sortBy === "durationMs"
          ? schema.sysAuditLogs.durationMs
          : input.sortBy === "statusCode"
            ? schema.sysAuditLogs.statusCode
            : schema.sysAuditLogs.createdAt;
      const orderExpr = input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);

      const matchingLogs = db
        .select({ id: schema.sysAuditLogs.id })
        .from(schema.sysAuditLogs)
        .leftJoin(actorUser, eq(schema.sysAuditLogs.userId, actorUser.id))
        .leftJoin(impersonatorUser, eq(schema.sysAuditLogs.impersonatedBy, impersonatorUser.id))
        .where(whereClause)
        .as("matching_audit_logs");
      const [total, rows] = await Promise.all([
        db.$count(matchingLogs),
        db
          .select({
            id: schema.sysAuditLogs.id,
            userId: schema.sysAuditLogs.userId,
            userName: actorUser.name,
            username: actorUser.username,
            impersonatedBy: schema.sysAuditLogs.impersonatedBy,
            impersonatedByName: impersonatorUser.name,
            impersonatedByUsername: impersonatorUser.username,
            sessionId: schema.sysAuditLogs.sessionId,
            action: schema.sysAuditLogs.action,
            method: schema.sysAuditLogs.method,
            path: schema.sysAuditLogs.path,
            durationMs: schema.sysAuditLogs.durationMs,
            statusCode: schema.sysAuditLogs.statusCode,
            hasDiff: sql<boolean>`COALESCE(${schema.sysAuditLogs.payload} ?| ARRAY['before', 'after'], false)`,
            ip: schema.sysAuditLogs.ip,
            createdAt: schema.sysAuditLogs.createdAt,
          })
          .from(schema.sysAuditLogs)
          .leftJoin(actorUser, eq(schema.sysAuditLogs.userId, actorUser.id))
          .leftJoin(impersonatorUser, eq(schema.sysAuditLogs.impersonatedBy, impersonatorUser.id))
          .where(whereClause)
          .orderBy(orderExpr, desc(schema.sysAuditLogs.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id,
          userId: row.userId,
          userName: row.userName ?? null,
          username: row.username ?? null,
          impersonatedBy: row.impersonatedBy,
          impersonatedByName: row.impersonatedByName ?? null,
          impersonatedByUsername: row.impersonatedByUsername ?? null,
          sessionId: row.sessionId,
          action: row.action,
          method: row.method,
          path: row.path,
          durationMs: row.durationMs,
          statusCode: row.statusCode,
          ip: row.ip,
          hasDiff: Boolean(row.hasDiff),
          createdAt: row.createdAt.toISOString(),
        })),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async getAuditLogById(id: number): Promise<AuditLogDetailDto> {
      const [row] = await db
        .select({
          id: schema.sysAuditLogs.id,
          userId: schema.sysAuditLogs.userId,
          userName: actorUser.name,
          username: actorUser.username,
          impersonatedBy: schema.sysAuditLogs.impersonatedBy,
          impersonatedByName: impersonatorUser.name,
          impersonatedByUsername: impersonatorUser.username,
          sessionId: schema.sysAuditLogs.sessionId,
          action: schema.sysAuditLogs.action,
          method: schema.sysAuditLogs.method,
          path: schema.sysAuditLogs.path,
          durationMs: schema.sysAuditLogs.durationMs,
          statusCode: schema.sysAuditLogs.statusCode,
          payload: schema.sysAuditLogs.payload,
          ip: schema.sysAuditLogs.ip,
          createdAt: schema.sysAuditLogs.createdAt,
        })
        .from(schema.sysAuditLogs)
        .leftJoin(actorUser, eq(schema.sysAuditLogs.userId, actorUser.id))
        .leftJoin(impersonatorUser, eq(schema.sysAuditLogs.impersonatedBy, impersonatorUser.id))
        .where(eq(schema.sysAuditLogs.id, id))
        .limit(1);

      if (!row) {
        throw DomainError.notFound("errors.auditLogNotFound");
      }

      return {
        id: row.id,
        userId: row.userId,
        userName: row.userName ?? null,
        username: row.username ?? null,
        impersonatedBy: row.impersonatedBy,
        impersonatedByName: row.impersonatedByName ?? null,
        impersonatedByUsername: row.impersonatedByUsername ?? null,
        sessionId: row.sessionId,
        action: row.action,
        method: row.method,
        path: row.path,
        durationMs: row.durationMs,
        statusCode: row.statusCode,
        ip: row.ip,
        hasDiff: hasAuditDiff(row.payload),
        payload: row.payload ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    },

    async listLoginLogs(input: ListLoginLogsInput): Promise<{
      items: LoginLogItemDto[];
      total: number;
      page: number;
      pageSize: number;
    }> {
      const conditions: SQL[] = [];

      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
        const keywordCond = or(
          ilike(schema.sysLoginLogs.username, pattern),
          ilike(schema.sysLoginLogs.ip, pattern),
          ilike(schema.sysLoginLogs.failReason, pattern),
          ilike(schema.sysUsers.name, pattern),
        );
        if (keywordCond) conditions.push(keywordCond);
      }

      if (input.status) {
        conditions.push(eq(schema.sysLoginLogs.status, input.status));
      }

      if (input.startAt) {
        conditions.push(gte(schema.sysLoginLogs.createdAt, timestampParam(input.startAt)));
      }

      if (input.endAt) {
        conditions.push(lte(schema.sysLoginLogs.createdAt, timestampParam(input.endAt)));
      }
      if (input.endBefore) {
        conditions.push(lt(schema.sysLoginLogs.createdAt, timestampParam(input.endBefore)));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumn =
        input.sortBy === "status" ? schema.sysLoginLogs.status : schema.sysLoginLogs.createdAt;
      const orderExpr = input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);

      const matchingLogs = db
        .select({ id: schema.sysLoginLogs.id })
        .from(schema.sysLoginLogs)
        .leftJoin(schema.sysUsers, eq(schema.sysLoginLogs.userId, schema.sysUsers.id))
        .where(whereClause)
        .as("matching_login_logs");
      const [total, rows] = await Promise.all([
        db.$count(matchingLogs),
        db
          .select({
            id: schema.sysLoginLogs.id,
            username: schema.sysLoginLogs.username,
            userId: schema.sysLoginLogs.userId,
            userName: schema.sysUsers.name,
            status: schema.sysLoginLogs.status,
            failReason: schema.sysLoginLogs.failReason,
            ip: schema.sysLoginLogs.ip,
            userAgent: schema.sysLoginLogs.userAgent,
            createdAt: schema.sysLoginLogs.createdAt,
          })
          .from(schema.sysLoginLogs)
          .leftJoin(schema.sysUsers, eq(schema.sysLoginLogs.userId, schema.sysUsers.id))
          .where(whereClause)
          .orderBy(orderExpr, desc(schema.sysLoginLogs.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id,
          username: row.username,
          userId: row.userId,
          userName: row.userName ?? null,
          status: row.status === "failure" ? "failure" : "success",
          failReason: row.failReason,
          ip: row.ip,
          userAgent: row.userAgent,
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
