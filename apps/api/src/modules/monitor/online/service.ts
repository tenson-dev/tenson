import {
  buildDataScopeFilter,
  type Database,
  resolveDeptSubtreeFilter,
  schema,
  toContainsLikePattern,
  USER_DATA_SCOPE_COLS,
} from "@workspace/db";
import { type AuthzSnapshot, SESSION_REVOKE_REASONS } from "@workspace/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  or,
  type SQL,
} from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import {
  assertCanGovernImpersonators,
  findActiveSuperAdminUserIds,
  verifyTargetUserGovernable,
} from "../../authz/service";
import type { SessionGovernanceService } from "../../sessions/service";
import type { OnlineSessionItemDto } from "./schema";

export interface ListOnlineSessionsInput {
  page: number;
  pageSize: number;
  keyword?: string;
  deptId?: number;
  impersonatedOnly?: boolean;
  sortBy: "createdAt" | "expiresAt" | "updatedAt";
  sortOrder: "asc" | "desc";
}

export function createOnlineMonitorService(
  db: Database,
  sessionGovernance: SessionGovernanceService,
) {
  return {
    async list(
      input: ListOnlineSessionsInput,
      actor: AuthzSnapshot,
      currentSessionId: string,
    ): Promise<{ items: OnlineSessionItemDto[]; total: number; page: number; pageSize: number }> {
      const now = new Date();
      const conditions: SQL[] = [gt(schema.session.expiresAt, now)];

      const scopeFilter = buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor);
      if (scopeFilter) {
        conditions.push(scopeFilter);
      }

      if (input.deptId !== undefined) {
        const deptFilter = await resolveDeptSubtreeFilter(db, schema.user.deptId, input.deptId);
        if (!deptFilter) {
          return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
        }
        conditions.push(deptFilter);
      }

      if (input.impersonatedOnly) {
        conditions.push(isNotNull(schema.session.impersonatedBy));
      }

      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
        const keywordCond = or(
          ilike(schema.user.username, pattern),
          ilike(schema.user.name, pattern),
          ilike(schema.user.email, pattern),
          ilike(schema.session.ipAddress, pattern),
        );
        if (keywordCond) {
          conditions.push(keywordCond);
        }
      }

      const whereClause = and(...conditions);
      const sortColumn =
        input.sortBy === "expiresAt"
          ? schema.session.expiresAt
          : input.sortBy === "updatedAt"
            ? schema.session.updatedAt
            : schema.session.createdAt;
      const orderExpr = input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);

      const [totalResult, rows] = await Promise.all([
        db
          .select({ total: count() })
          .from(schema.session)
          .innerJoin(schema.user, eq(schema.session.userId, schema.user.id))
          .where(whereClause),
        db
          .select({
            sessionId: schema.session.id,
            userId: schema.session.userId,
            username: schema.user.username,
            name: schema.user.name,
            email: schema.user.email,
            deptId: schema.user.deptId,
            deptName: schema.sysDepartments.name,
            ipAddress: schema.session.ipAddress,
            userAgent: schema.session.userAgent,
            impersonatedBy: schema.session.impersonatedBy,
            createdAt: schema.session.createdAt,
            updatedAt: schema.session.updatedAt,
            expiresAt: schema.session.expiresAt,
          })
          .from(schema.session)
          .innerJoin(schema.user, eq(schema.session.userId, schema.user.id))
          .leftJoin(schema.sysDepartments, eq(schema.user.deptId, schema.sysDepartments.id))
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.session.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      if (rows.length === 0) {
        return {
          items: [],
          total: Number(totalResult[0]?.total ?? 0),
          page: input.page,
          pageSize: input.pageSize,
        };
      }

      const userIds = Array.from(new Set(rows.map((row) => row.userId)));
      const operatorIds = Array.from(
        new Set(rows.map((row) => row.impersonatedBy).filter((id): id is string => Boolean(id))),
      );

      const [superAdminUserIds, operatorRows] = await Promise.all([
        findActiveSuperAdminUserIds(db, userIds),
        operatorIds.length > 0
          ? db
              .select({
                id: schema.user.id,
                username: schema.user.username,
                name: schema.user.name,
              })
              .from(schema.user)
              .where(inArray(schema.user.id, operatorIds))
          : Promise.resolve([]),
      ]);

      const operatorById = new Map(operatorRows.map((row) => [row.id, row]));

      const items: OnlineSessionItemDto[] = rows.map((row) => {
        const operator = row.impersonatedBy ? operatorById.get(row.impersonatedBy) : undefined;
        return {
          sessionId: row.sessionId,
          userId: row.userId,
          username: row.username,
          name: row.name,
          email: row.email,
          deptId: row.deptId,
          deptName: row.deptName,
          ipAddress: row.ipAddress,
          userAgent: row.userAgent,
          impersonatedBy: row.impersonatedBy,
          impersonatedByUsername: operator?.username ?? null,
          impersonatedByName: operator?.name ?? null,
          isSuperAdmin: superAdminUserIds.has(row.userId),
          isCurrentSession: row.sessionId === currentSessionId,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          expiresAt: row.expiresAt.toISOString(),
        };
      });

      return {
        items,
        total: Number(totalResult[0]?.total ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async revokeSession(
      input: { sessionId: string; headers: Headers },
      actor: AuthzSnapshot,
      currentSessionId: string,
    ): Promise<{ revoked: true; sessionId: string; userId: string }> {
      if (input.sessionId === currentSessionId) {
        throw DomainError.badRequest("errors.revokeCurrentSession");
      }

      let targetUsername: string | null = null;
      const targetSession = await sessionGovernance.revokeActiveSessionById({
        headers: input.headers,
        sessionId: input.sessionId,
        reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
        message: "您的当前会话已被管理员强制下线，请重新登录",
        async authorize(summary) {
          const targetUser = await verifyTargetUserGovernable(db, summary.userId, actor);
          targetUsername = targetUser.username;
          await assertCanGovernImpersonators(db, actor, [summary.impersonatedBy]);
        },
      });

      recordAuditDiff({
        meta: {
          sessionId: targetSession.id,
          targetUserId: targetSession.userId,
          targetUsername,
          ipAddress: targetSession.ipAddress,
        },
      });

      return {
        revoked: true,
        sessionId: targetSession.id,
        userId: targetSession.userId,
      };
    },

    async revokeUserSessions(
      input: { userId: string; headers: Headers },
      actor: AuthzSnapshot,
      currentSessionId: string,
    ): Promise<{ revoked: true; userId: string; revokedCount: number }> {
      if (input.userId === actor.userId) {
        throw DomainError.badRequest("errors.revokeSelf");
      }

      const targetUser = await verifyTargetUserGovernable(db, input.userId, actor);

      const [activeOwnSessions, callerImpersonatedByTarget] = await Promise.all([
        sessionGovernance.listActiveSessionSummariesByUser(input.userId),
        sessionGovernance.isSessionImpersonatedBy(currentSessionId, input.userId),
      ]);

      if (
        activeOwnSessions.some((sess) => sess.id === currentSessionId) ||
        callerImpersonatedByTarget
      ) {
        throw DomainError.badRequest("errors.revokeUserWithCurrentSession");
      }

      await assertCanGovernImpersonators(
        db,
        actor,
        activeOwnSessions.map((sess) => sess.impersonatedBy),
      );

      const revocation = await sessionGovernance.revokeUserSessions({
        headers: input.headers,
        userId: input.userId,
        reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        message: "管理员已强制下线您的全部活跃会话，请重新登录",
        impersonationMessage: "模拟登录操作人的会话已被管理员强制下线，当前会话已终止",
      });

      const revokedCount = activeOwnSessions.length + revocation.revokedImpersonationCount;
      recordAuditDiff({
        meta: {
          targetUserId: input.userId,
          targetUsername: targetUser.username,
          revokedCount,
        },
      });

      return {
        revoked: true,
        userId: input.userId,
        revokedCount,
      };
    },
  };
}

export type OnlineMonitorService = ReturnType<typeof createOnlineMonitorService>;
