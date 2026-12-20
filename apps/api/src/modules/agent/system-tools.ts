import { defineAgentTool, redactChatText, type AgentAuthContext } from "@tenson/agent/server";
import { filterDeptIdsInDataScope, schema, USER_DATA_SCOPE_COLS, withDataScope } from "@tenson/db";
import {
  DATA_SCOPE_VALUES,
  isLtreeDescendantOrEqual,
  PERMISSIONS,
  REDACTED_VALUE,
} from "@tenson/shared";
import { DEFAULT_TIMEZONE, isTimeZone } from "@tenson/shared/i18n";
import { isSensitiveConfigKey, systemSettings } from "@tenson/shared/settings";
import { eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import type { ApiRuntime } from "../../lib/runtime";
import { createDepartmentService } from "../departments/service";
import { createLogsService } from "../logs/service";
import { createRoleService } from "../roles/service";
import { createSettingsService } from "../settings/service";

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_LOG_PAGE_SIZE = 20;
const MAX_ROLE_PAGE_SIZE = 50;
const MAX_PAGE = 100;
const MAX_USER_AGENT_LENGTH = 200;

const timeBoundSchema = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);
const logStatusSchema = z.enum(["success", "failure"]);
const entityStatusSchema = z.enum(["active", "disabled"]);

const roleSummarySchema = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
  dataScope: z.enum(DATA_SCOPE_VALUES),
  status: entityStatusSchema,
  permissionCount: z.number().int().nonnegative(),
  customDeptCount: z.number().int().nonnegative(),
  userCount: z.number().int().nonnegative(),
});

const roleDetailSchema = z.object({
  id: z.number().int(),
  code: z.string(),
  name: z.string(),
  dataScope: z.enum(DATA_SCOPE_VALUES),
  status: entityStatusSchema,
  permissionCodes: z.array(z.string()),
  customDeptIds: z.array(z.number().int()),
  userCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

function assertNotImpersonated(context: AgentAuthContext): void {
  if (context.impersonatedBy) {
    throw DomainError.forbidden("errors.forbidden");
  }
}

function parseCalendarDate(value: string): { year: number; month: number; day: number } {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) {
    throw DomainError.badRequest("errors.invalidInput");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw DomainError.badRequest("errors.invalidInput");
  }
  return { year, month, day };
}

function localMidnightUtcIso(dateStr: string, timezone: string): string {
  const { year, month, day } = parseCalendarDate(dateStr);
  const targetUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const wallTimeAsUtc = (ms: number) => {
    const parts = formatter.formatToParts(new Date(ms));
    const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
    return Date.UTC(
      read("year"),
      read("month") - 1,
      read("day"),
      read("hour"),
      read("minute"),
      read("second"),
    );
  };
  // Two-pass offset refinement handles DST transitions accurately.
  const first = targetUtc - (wallTimeAsUtc(targetUtc) - targetUtc);
  const second = first - (wallTimeAsUtc(first) - targetUtc);
  return new Date(second).toISOString();
}

function nextCalendarDate(dateStr: string): string {
  const { year, month, day } = parseCalendarDate(dateStr);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

/**
 * Resolves date-only or ISO datetime log query bounds in the requester's IANA Time Zone.
 * Date-only `endAt` becomes an exclusive `endBefore` at local midnight of the next calendar day.
 */
export function resolveLogTimeWindow(
  startAt: string | undefined,
  endAt: string | undefined,
  timezone: string,
): { startAt?: string; endAt?: string; endBefore?: string } {
  const effectiveTimezone = isTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const resolved: { startAt?: string; endAt?: string; endBefore?: string } = {};
  if (startAt) {
    resolved.startAt = DATE_ONLY_PATTERN.test(startAt)
      ? localMidnightUtcIso(startAt, effectiveTimezone)
      : startAt;
  }
  if (endAt) {
    if (DATE_ONLY_PATTERN.test(endAt)) {
      resolved.endBefore = localMidnightUtcIso(nextCalendarDate(endAt), effectiveTimezone);
    } else {
      resolved.endAt = endAt;
    }
  }
  return resolved;
}

function sanitizePath(rawPath: string): string {
  const queryIndex = rawPath.indexOf("?");
  const pathname = queryIndex >= 0 ? rawPath.slice(0, queryIndex) : rawPath;
  return redactChatText(pathname);
}

function redactNullable(value: string | null | undefined, maxLength?: number): string | null {
  if (!value) return null;
  const redacted = redactChatText(value);
  return maxLength !== undefined && redacted.length > maxLength
    ? redacted.slice(0, maxLength)
    : redacted;
}

function computeSetDiff<T extends string | number>(left: readonly T[], right: readonly T[]) {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  const sort = (a: T, b: T) =>
    typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
  const onlyInLeft = [...leftSet].filter((item) => !rightSet.has(item)).sort(sort);
  const onlyInRight = [...rightSet].filter((item) => !leftSet.has(item)).sort(sort);
  const commonCount = [...leftSet].filter((item) => rightSet.has(item)).length;
  return { onlyInLeft, onlyInRight, commonCount };
}

function isRoleSelectorValid(ref: { id?: number; code?: string }) {
  return ref.id !== undefined || (ref.code !== undefined && ref.code.trim().length > 0);
}

export function systemReadonlyTools(runtime: ApiRuntime) {
  const { db, authzService, configValues } = runtime;
  const departmentService = createDepartmentService(db, authzService, {
    enableDemoModules: runtime.enableDemoModules,
  });
  const roleService = createRoleService(db, authzService);
  const logsService = createLogsService(db);
  const settingsService = createSettingsService(db, configValues);

  async function resolveRole(ref: { id?: number; code?: string }) {
    if (ref.id !== undefined) {
      try {
        return await roleService.getById(ref.id);
      } catch (error) {
        if (error instanceof DomainError && error.status === 404) return null;
        throw error;
      }
    }
    const normalizedCode = ref.code?.trim().toLowerCase();
    if (!normalizedCode) return null;
    const [row] = await db
      .select({ id: schema.sysRoles.id })
      .from(schema.sysRoles)
      .where(eq(schema.sysRoles.code, normalizedCode))
      .limit(1);
    return row ? roleService.getById(row.id) : null;
  }

  const getDepartmentTree = defineAgentTool({
    name: "getDepartmentTree",
    description:
      "Summarize the Department organization tree and active member counts within the requester's Data Scope.",
    permission: PERMISSIONS.SYSTEM_DEPT_LIST,
    riskLevel: "read",
    lazy: true,
    cache: true,
    inputSchema: z.strictObject({
      deptId: z.int().positive().optional(),
      keyword: z.string().trim().max(100).optional(),
      status: entityStatusSchema.optional(),
    }),
    outputSchema: z.object({
      found: z.boolean(),
      totalDepartments: z.int().nonnegative(),
      totalMembers: z.int().nonnegative(),
      departments: z.array(
        z.object({
          id: z.int(),
          parentId: z.int().nullable(),
          name: z.string(),
          status: entityStatusSchema,
          sortOrder: z.int(),
          depth: z.int().nonnegative(),
          directMemberCount: z.int().nonnegative(),
          subtreeMemberCount: z.int().nonnegative(),
        }),
      ),
    }),
  }).server(async (input, { context }) => {
    assertNotImpersonated(context);
    const allDepartments = await departmentService.list({});
    const visibleIds = await filterDeptIdsInDataScope(
      db,
      context,
      allDepartments.map((dept) => dept.id),
    );
    const visibleDepartments = allDepartments.filter((dept) => visibleIds.has(dept.id));

    let scopedDepartments = visibleDepartments;
    if (input.deptId !== undefined) {
      const target = visibleDepartments.find((dept) => dept.id === input.deptId);
      if (!target) {
        return { found: false, totalDepartments: 0, totalMembers: 0, departments: [] };
      }
      scopedDepartments = visibleDepartments.filter((dept) =>
        isLtreeDescendantOrEqual(dept.path, target.path),
      );
    }

    if (scopedDepartments.length === 0) {
      return {
        found: input.deptId === undefined,
        totalDepartments: 0,
        totalMembers: 0,
        departments: [],
      };
    }

    const scopedIds = scopedDepartments.map((dept) => dept.id);
    const memberCountRows = await db
      .select({
        deptId: schema.sysUsers.deptId,
        count: sql<number>`count(*)::int`,
      })
      .from(schema.sysUsers)
      .where(
        withDataScope(
          USER_DATA_SCOPE_COLS,
          context,
          isNull(schema.sysUsers.deletedAt),
          inArray(schema.sysUsers.deptId, scopedIds),
        ),
      )
      .groupBy(schema.sysUsers.deptId);

    const directCounts = new Map<number, number>();
    for (const row of memberCountRows) {
      if (row.deptId !== null) {
        directCounts.set(row.deptId, Number(row.count));
      }
    }

    const scopedById = new Map(scopedDepartments.map((dept) => [dept.id, dept]));
    const childrenByParent = new Map<number, number[]>();
    for (const dept of scopedDepartments) {
      if (dept.parentId !== null && scopedById.has(dept.parentId)) {
        const list = childrenByParent.get(dept.parentId) ?? [];
        list.push(dept.id);
        childrenByParent.set(dept.parentId, list);
      }
    }

    const subtreeMemo = new Map<number, number>();
    const subtreeCount = (id: number): number => {
      const cached = subtreeMemo.get(id);
      if (cached !== undefined) return cached;
      let total = directCounts.get(id) ?? 0;
      for (const childId of childrenByParent.get(id) ?? []) {
        total += subtreeCount(childId);
      }
      subtreeMemo.set(id, total);
      return total;
    };

    const depthMemo = new Map<number, number>();
    const relativeDepth = (id: number): number => {
      const cached = depthMemo.get(id);
      if (cached !== undefined) return cached;
      const dept = scopedById.get(id);
      if (!dept || dept.parentId === null || !scopedById.has(dept.parentId)) {
        depthMemo.set(id, 0);
        return 0;
      }
      const depth = relativeDepth(dept.parentId) + 1;
      depthMemo.set(id, depth);
      return depth;
    };

    const lowerKeyword = input.keyword?.toLowerCase();
    const filtered = scopedDepartments.filter((dept) => {
      if (input.status && dept.status !== input.status) return false;
      if (lowerKeyword && !dept.name.toLowerCase().includes(lowerKeyword)) return false;
      return true;
    });
    const filteredIds = new Set(filtered.map((dept) => dept.id));
    for (const dept of filtered) {
      context.observeDepartment?.(dept.id);
    }

    const totalMembers = filtered.reduce((sum, dept) => sum + (directCounts.get(dept.id) ?? 0), 0);
    return {
      found: true,
      totalDepartments: filtered.length,
      totalMembers,
      departments: filtered.map((dept) => ({
        id: dept.id,
        // Mask out-of-scope or filtered-out ancestor IDs so callers cannot infer hidden nodes.
        parentId: dept.parentId !== null && filteredIds.has(dept.parentId) ? dept.parentId : null,
        name: dept.name,
        status: dept.status,
        sortOrder: dept.sortOrder,
        depth: relativeDepth(dept.id),
        directMemberCount: directCounts.get(dept.id) ?? 0,
        subtreeMemberCount: subtreeCount(dept.id),
      })),
    };
  });

  const listRoles = defineAgentTool({
    name: "listRoles",
    description:
      "List Roles with their Data Scope, status, Permission count, and assigned User count.",
    permission: PERMISSIONS.SYSTEM_ROLE_LIST,
    riskLevel: "read",
    lazy: true,
    cache: true,
    inputSchema: z.strictObject({
      keyword: z.string().trim().max(100).optional(),
      status: entityStatusSchema.optional(),
      page: z.int().min(1).max(MAX_PAGE).default(1),
      pageSize: z.int().min(1).max(MAX_ROLE_PAGE_SIZE).default(20),
    }),
    outputSchema: z.object({
      total: z.int().nonnegative(),
      page: z.int().min(1),
      pageSize: z.int().min(1),
      items: z.array(roleSummarySchema),
    }),
  }).server(async (input, { context }) => {
    assertNotImpersonated(context);
    const result = await roleService.list({
      keyword: input.keyword,
      status: input.status,
      page: input.page ?? 1,
      pageSize: input.pageSize ?? 20,
      sortBy: "id",
      sortOrder: "asc",
    });
    return {
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      items: result.items.map((role) => ({
        id: role.id,
        code: role.code,
        name: role.name,
        dataScope: role.dataScope,
        status: role.status,
        permissionCount: role.permissionCodes.length,
        customDeptCount: role.customDeptIds.length,
        userCount: role.userCount,
      })),
    };
  });

  const getRole = defineAgentTool({
    name: "getRole",
    description: "Get a Role's full Permission list, Data Scope rule, and assigned User count.",
    permission: PERMISSIONS.SYSTEM_ROLE_LIST,
    riskLevel: "read",
    lazy: true,
    cache: true,
    inputSchema: z
      .strictObject({
        id: z.int().positive().optional(),
        code: z.string().trim().min(1).max(64).optional(),
      })
      .refine(isRoleSelectorValid, "Provide either id or code."),
    outputSchema: z.object({
      found: z.boolean(),
      role: roleDetailSchema.nullable(),
    }),
  }).server(async (input, { context }) => {
    assertNotImpersonated(context);
    const role = await resolveRole(input);
    if (!role) return { found: false, role: null };
    return {
      found: true,
      role: {
        id: role.id,
        code: role.code,
        name: role.name,
        dataScope: role.dataScope,
        status: role.status,
        permissionCodes: role.permissionCodes,
        customDeptIds: role.customDeptIds,
        userCount: role.userCount,
        createdAt: role.createdAt,
        updatedAt: role.updatedAt,
      },
    };
  });

  const compareRoles = defineAgentTool({
    name: "compareRoles",
    description:
      "Compare two Roles' Permissions, Data Scope rules, and custom Department bindings.",
    permission: PERMISSIONS.SYSTEM_ROLE_LIST,
    riskLevel: "read",
    lazy: true,
    cache: true,
    inputSchema: z
      .strictObject({
        leftRoleId: z.int().positive().optional(),
        leftRoleCode: z.string().trim().min(1).max(64).optional(),
        rightRoleId: z.int().positive().optional(),
        rightRoleCode: z.string().trim().min(1).max(64).optional(),
      })
      .refine(
        (input) =>
          isRoleSelectorValid({ id: input.leftRoleId, code: input.leftRoleCode }) &&
          isRoleSelectorValid({ id: input.rightRoleId, code: input.rightRoleCode }),
        "Provide an id or code for both left and right Roles.",
      ),
    outputSchema: z.object({
      found: z.boolean(),
      missing: z.array(z.enum(["left", "right"])),
      left: roleSummarySchema.nullable(),
      right: roleSummarySchema.nullable(),
      dataScopeChanged: z.boolean(),
      statusChanged: z.boolean(),
      onlyInLeft: z.array(z.string()),
      onlyInRight: z.array(z.string()),
      commonCount: z.int().nonnegative(),
      customDeptDiff: z.object({
        onlyInLeft: z.array(z.int()),
        onlyInRight: z.array(z.int()),
      }),
    }),
  }).server(async (input, { context }) => {
    assertNotImpersonated(context);
    const [left, right] = await Promise.all([
      resolveRole({ id: input.leftRoleId, code: input.leftRoleCode }),
      resolveRole({ id: input.rightRoleId, code: input.rightRoleCode }),
    ]);
    const missing: Array<"left" | "right"> = [];
    if (!left) missing.push("left");
    if (!right) missing.push("right");
    if (!left || !right) {
      return {
        found: false,
        missing,
        left: null,
        right: null,
        dataScopeChanged: false,
        statusChanged: false,
        onlyInLeft: [],
        onlyInRight: [],
        commonCount: 0,
        customDeptDiff: { onlyInLeft: [], onlyInRight: [] },
      };
    }
    const permDiff = computeSetDiff(left.permissionCodes, right.permissionCodes);
    const deptDiff = computeSetDiff(left.customDeptIds, right.customDeptIds);
    const toSummary = (role: typeof left) => ({
      id: role.id,
      code: role.code,
      name: role.name,
      dataScope: role.dataScope,
      status: role.status,
      permissionCount: role.permissionCodes.length,
      customDeptCount: role.customDeptIds.length,
      userCount: role.userCount,
    });
    return {
      found: true,
      missing: [],
      left: toSummary(left),
      right: toSummary(right),
      dataScopeChanged: left.dataScope !== right.dataScope,
      statusChanged: left.status !== right.status,
      onlyInLeft: permDiff.onlyInLeft,
      onlyInRight: permDiff.onlyInRight,
      commonCount: permDiff.commonCount,
      customDeptDiff: {
        onlyInLeft: deptDiff.onlyInLeft,
        onlyInRight: deptDiff.onlyInRight,
      },
    };
  });

  const searchAuditLogs = defineAgentTool({
    name: "searchAuditLogs",
    description:
      "Search redacted Audit Log summaries by time range (in the requester's Time Zone), actor, module, action, or outcome. Raw request payloads are never returned.",
    permission: PERMISSIONS.LOG_AUDIT_LIST,
    riskLevel: "read",
    lazy: true,
    cache: true,
    inputSchema: z.strictObject({
      startAt: timeBoundSchema.optional(),
      endAt: timeBoundSchema.optional(),
      actor: z.string().trim().max(128).optional(),
      module: z.string().trim().max(64).optional(),
      action: z.string().trim().max(120).optional(),
      status: logStatusSchema.optional(),
      keyword: z.string().trim().max(100).optional(),
      page: z.int().min(1).max(MAX_PAGE).default(1),
      pageSize: z.int().min(1).max(MAX_LOG_PAGE_SIZE).default(10),
    }),
    outputSchema: z.object({
      timezone: z.string(),
      total: z.int().nonnegative(),
      page: z.int().min(1),
      pageSize: z.int().min(1),
      summary: z.object({
        success: z.int().nonnegative(),
        failure: z.int().nonnegative(),
      }),
      items: z.array(
        z.object({
          id: z.int(),
          actorType: z.enum(["user", "agent"]),
          userId: z.string().nullable(),
          username: z.string().nullable(),
          userName: z.string().nullable(),
          impersonatedBy: z.string().nullable(),
          impersonatedByUsername: z.string().nullable(),
          action: z.string(),
          method: z.string(),
          path: z.string(),
          statusCode: z.int(),
          outcome: logStatusSchema,
          durationMs: z.int(),
          ip: z.string().nullable(),
          hasDiff: z.boolean(),
          createdAt: z.string(),
        }),
      ),
    }),
  }).server(async (input, { context }) => {
    assertNotImpersonated(context);
    const timezone = context.preferences?.timezone ?? DEFAULT_TIMEZONE;
    const window = resolveLogTimeWindow(input.startAt, input.endAt, timezone);
    const result = await logsService.summarizeAuditLogs({
      ...window,
      actorKeyword: input.actor,
      modulePrefix: input.module,
      action: input.action,
      outcome: input.status,
      keyword: input.keyword,
      page: input.page ?? 1,
      pageSize: input.pageSize ?? 10,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    return {
      timezone: isTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      summary: result.summary,
      items: result.items.map((row) => ({
        id: row.id,
        actorType: row.actorType,
        userId: row.userId,
        username: redactNullable(row.username),
        userName: redactNullable(row.userName),
        impersonatedBy: row.impersonatedBy,
        impersonatedByUsername: redactNullable(row.impersonatedByUsername),
        action: redactChatText(row.action),
        method: row.method,
        path: sanitizePath(row.path),
        statusCode: row.statusCode,
        outcome: row.statusCode < 400 ? "success" : "failure",
        durationMs: row.durationMs,
        ip: row.ip,
        hasDiff: row.hasDiff,
        createdAt: row.createdAt,
      })),
    };
  });

  const searchLoginLogs = defineAgentTool({
    name: "searchLoginLogs",
    description:
      "Search redacted Login Log summaries by time range (in the requester's Time Zone), actor, status, or keyword.",
    permission: PERMISSIONS.LOG_LOGIN_LIST,
    riskLevel: "read",
    lazy: true,
    cache: true,
    inputSchema: z.strictObject({
      startAt: timeBoundSchema.optional(),
      endAt: timeBoundSchema.optional(),
      actor: z.string().trim().max(128).optional(),
      status: logStatusSchema.optional(),
      keyword: z.string().trim().max(100).optional(),
      page: z.int().min(1).max(MAX_PAGE).default(1),
      pageSize: z.int().min(1).max(MAX_LOG_PAGE_SIZE).default(10),
    }),
    outputSchema: z.object({
      timezone: z.string(),
      total: z.int().nonnegative(),
      page: z.int().min(1),
      pageSize: z.int().min(1),
      summary: z.object({
        success: z.int().nonnegative(),
        failure: z.int().nonnegative(),
      }),
      items: z.array(
        z.object({
          id: z.int(),
          username: z.string(),
          userId: z.string().nullable(),
          userName: z.string().nullable(),
          status: logStatusSchema,
          failReason: z.string().nullable(),
          ip: z.string().nullable(),
          userAgent: z.string().nullable(),
          createdAt: z.string(),
        }),
      ),
    }),
  }).server(async (input, { context }) => {
    assertNotImpersonated(context);
    const timezone = context.preferences?.timezone ?? DEFAULT_TIMEZONE;
    const window = resolveLogTimeWindow(input.startAt, input.endAt, timezone);
    const result = await logsService.summarizeLoginLogs({
      ...window,
      actorKeyword: input.actor,
      status: input.status,
      keyword: input.keyword,
      page: input.page ?? 1,
      pageSize: input.pageSize ?? 10,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    return {
      timezone: isTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      summary: result.summary,
      items: result.items.map((row) => ({
        id: row.id,
        username: redactChatText(row.username),
        userId: row.userId,
        userName: redactNullable(row.userName),
        status: row.status,
        failReason: redactNullable(row.failReason),
        ip: row.ip,
        userAgent: redactNullable(row.userAgent, MAX_USER_AGENT_LENGTH),
        createdAt: row.createdAt,
      })),
    };
  });

  const getSystemSettings = defineAgentTool({
    name: "getSystemSettings",
    description:
      "Read registered System Settings and their effective values. Sensitive or unregistered keys are never disclosed.",
    permission: PERMISSIONS.SYSTEM_SETTING_READ,
    riskLevel: "read",
    lazy: true,
    cache: true,
    inputSchema: z.strictObject({
      group: z.string().trim().min(1).max(64).optional(),
      keys: z.array(z.string().trim().min(1).max(128)).max(30).optional(),
      publicOnly: z.boolean().optional(),
    }),
    outputSchema: z.object({
      items: z.array(
        z.object({
          key: z.string(),
          group: z.string(),
          name: z.string(),
          visibility: z.enum(["public", "internal"]),
          sensitive: z.boolean(),
          configured: z.boolean(),
          source: z.enum(["default", "config", "invalid"]),
          value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
          defaultValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
          updatedAt: z.string().nullable(),
        }),
      ),
    }),
  }).server(async (input, { context }) => {
    assertNotImpersonated(context);
    const keyFilter = input.keys ? new Set(input.keys) : undefined;
    const { groups } = await settingsService.list();
    const items: Array<{
      key: string;
      group: string;
      name: string;
      visibility: "public" | "internal";
      sensitive: boolean;
      configured: boolean;
      source: "default" | "config" | "invalid";
      value: string | number | boolean | null;
      defaultValue: string | number | boolean | null;
      updatedAt: string | null;
    }> = [];

    for (const group of groups) {
      if (input.group && group.id !== input.group) continue;
      for (const item of group.items) {
        if (keyFilter && !keyFilter.has(item.key)) continue;
        const definition = systemSettings.get(item.key);
        if (!definition) continue;
        const visibility = definition.visibility === "public" ? "public" : "internal";
        if (input.publicOnly && visibility !== "public") continue;
        const sensitive = item.sensitive || isSensitiveConfigKey(item.key);
        const redactValue = (val: string | number | boolean | null) =>
          typeof val === "string" ? redactChatText(val) : val;
        items.push({
          key: item.key,
          group: group.id,
          name: definition.name,
          visibility,
          sensitive,
          configured: item.configured,
          source: item.source,
          value: sensitive ? REDACTED_VALUE : redactValue(item.value),
          defaultValue: sensitive ? null : redactValue(item.defaultValue),
          updatedAt: item.updatedAt,
        });
      }
    }
    return { items };
  });

  return {
    tools: [
      getDepartmentTree,
      listRoles,
      getRole,
      compareRoles,
      searchAuditLogs,
      searchLoginLogs,
      getSystemSettings,
    ],
  };
}
