import {
  assertCanGovernTargetUser,
  buildDataScopeFilter,
  type Database,
  schema,
} from "@workspace/db";
import {
  type AuthzSnapshot,
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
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
  sql,
} from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { AuditDiffRecorder } from "../../../middlewares/audit";
import { loadUserAuthzSnapshot } from "../../authz/service";
import type { RealtimeEventHub } from "../../events/hub";
import type { SessionGovernanceService } from "../../sessions/service";
import type { OnlineSessionItemDto } from "./schema";

const USER_SCOPE_COLS = {
  deptId: schema.user.deptId,
  createdBy: schema.user.createdBy,
};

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
  eventHub: RealtimeEventHub,
) {
  async function assertTargetUserGovernable(
    targetUserId: string,
    actor: AuthzSnapshot,
  ): Promise<{ id: string; username: string | null; name: string }> {
    const [targetUser] = await db
      .select({
        id: schema.user.id,
        username: schema.user.username,
        name: schema.user.name,
      })
      .from(schema.user)
      .where(eq(schema.user.id, targetUserId))
      .limit(1);

    if (!targetUser) {
      throw DomainError.notFound("用户不存在");
    }

    const scopeFilter = buildDataScopeFilter(USER_SCOPE_COLS, actor);
    if (scopeFilter) {
      const visible = await db
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(and(eq(schema.user.id, targetUserId), scopeFilter))
        .limit(1);
      if (visible.length === 0) {
        throw DomainError.forbidden("目标用户超出您的数据范围");
      }
    }

    const targetSnapshot = await loadUserAuthzSnapshot(db, targetUserId);
    await assertCanGovernTargetUser(db, actor, targetSnapshot);
    return targetUser;
  }

  return {
    async list(
      input: ListOnlineSessionsInput,
      actor: AuthzSnapshot,
      currentSessionId: string,
    ): Promise<{ items: OnlineSessionItemDto[]; total: number; page: number; pageSize: number }> {
      const now = new Date();
      const conditions: SQL[] = [gt(schema.session.expiresAt, now)];

      const scopeFilter = buildDataScopeFilter(USER_SCOPE_COLS, actor);
      if (scopeFilter) {
        conditions.push(scopeFilter);
      }

      if (input.deptId !== undefined) {
        const [dept] = await db
          .select({ path: schema.sysDepartments.path })
          .from(schema.sysDepartments)
          .where(eq(schema.sysDepartments.id, input.deptId))
          .limit(1);
        if (!dept) {
          return { items: [], total: 0, page: input.page, pageSize: input.pageSize };
        }
        conditions.push(
          sql`${schema.user.deptId} IN (SELECT ${schema.sysDepartments.id} FROM ${schema.sysDepartments} WHERE ${schema.sysDepartments.path} <@ ${dept.path}::ltree)`,
        );
      }

      if (input.impersonatedOnly) {
        conditions.push(isNotNull(schema.session.impersonatedBy));
      }

      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = `%${input.keyword.trim()}%`;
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

      const [superAdminRows, operatorRows] = await Promise.all([
        db
          .select({ userId: schema.sysUserRoles.userId })
          .from(schema.sysUserRoles)
          .innerJoin(schema.sysRoles, eq(schema.sysUserRoles.roleId, schema.sysRoles.id))
          .where(
            and(
              inArray(schema.sysUserRoles.userId, userIds),
              eq(schema.sysRoles.code, SUPER_ADMIN_ROLE_CODE),
              eq(schema.sysRoles.status, "active"),
            ),
          ),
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

      const superAdminUserIds = new Set(superAdminRows.map((row) => row.userId));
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
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ revoked: true; sessionId: string; userId: string }> {
      if (input.sessionId === currentSessionId) {
        throw DomainError.badRequest("不能强退当前正在使用的会话");
      }

      const [targetSession] = await db
        .select({
          id: schema.session.id,
          token: schema.session.token,
          userId: schema.session.userId,
          ipAddress: schema.session.ipAddress,
          impersonatedBy: schema.session.impersonatedBy,
          expiresAt: schema.session.expiresAt,
        })
        .from(schema.session)
        .where(eq(schema.session.id, input.sessionId))
        .limit(1);

      if (!targetSession || targetSession.expiresAt <= new Date()) {
        throw DomainError.notFound("在线会话不存在或已过期");
      }

      const targetUser = await assertTargetUserGovernable(targetSession.userId, actor);

      if (targetSession.impersonatedBy && !actor.isSuperAdmin) {
        const operatorSnapshot = await loadUserAuthzSnapshot(db, targetSession.impersonatedBy);
        await assertCanGovernTargetUser(db, actor, operatorSnapshot);
      }

      await sessionGovernance.revokeUserSession({
        headers: input.headers,
        sessionToken: targetSession.token,
      });

      await eventHub.publishToSession(targetSession.id, {
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
          message: "您的当前会话已被管理员强制下线，请重新登录",
          sessionId: targetSession.id,
          userId: targetSession.userId,
          revokedAt: new Date().toISOString(),
        },
      });

      onAuditDiff?.({
        meta: {
          sessionId: targetSession.id,
          targetUserId: targetSession.userId,
          targetUsername: targetUser.username,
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
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ revoked: true; userId: string; revokedCount: number }> {
      if (input.userId === actor.userId) {
        throw DomainError.badRequest("不能强退当前登录的自己");
      }

      const targetUser = await assertTargetUserGovernable(input.userId, actor);

      const now = new Date();
      const [activeOwnSessions, activeImpersonationSessions] = await Promise.all([
        db
          .select({
            id: schema.session.id,
            impersonatedBy: schema.session.impersonatedBy,
          })
          .from(schema.session)
          .where(and(eq(schema.session.userId, input.userId), gt(schema.session.expiresAt, now))),
        db
          .select({ id: schema.session.id })
          .from(schema.session)
          .where(
            and(eq(schema.session.impersonatedBy, input.userId), gt(schema.session.expiresAt, now)),
          ),
      ]);

      if (
        activeOwnSessions.some((sess) => sess.id === currentSessionId) ||
        activeImpersonationSessions.some((sess) => sess.id === currentSessionId)
      ) {
        throw DomainError.badRequest("不能强退包含当前正在使用会话的用户");
      }

      if (!actor.isSuperAdmin) {
        const operatorIds = Array.from(
          new Set(
            activeOwnSessions
              .map((sess) => sess.impersonatedBy)
              .filter((id): id is string => Boolean(id)),
          ),
        );
        for (const operatorId of operatorIds) {
          const operatorSnapshot = await loadUserAuthzSnapshot(db, operatorId);
          await assertCanGovernTargetUser(db, actor, operatorSnapshot);
        }
      }

      await sessionGovernance.revokeUserSessions({
        headers: input.headers,
        userId: input.userId,
      });

      const revokedAt = new Date().toISOString();
      const eventPayload = {
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
          message: "管理员已强制下线您的全部活跃会话，请重新登录",
          userId: input.userId,
          revokedAt,
        },
      } as const;

      await Promise.all([
        eventHub.publishToUser(input.userId, eventPayload),
        ...activeImpersonationSessions.map((sess) =>
          eventHub.publishToSession(sess.id, {
            type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
            payload: {
              reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
              message: "模拟登录操作人的会话已被管理员强制下线，当前会话已终止",
              sessionId: sess.id,
              userId: input.userId,
              revokedAt,
            },
          }),
        ),
      ]);

      const revokedCount = activeOwnSessions.length + activeImpersonationSessions.length;
      onAuditDiff?.({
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
