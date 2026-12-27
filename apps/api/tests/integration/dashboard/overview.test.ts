import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { dashboardOverviewResponseSchema } from "../../../src/modules/dashboard/schema";
import { roleItemSchema } from "../../../src/modules/roles/schema";
import { createApiTestHarness, type ApiTestHarness, type TestSession } from "../../support/harness";

const path = "/api/dashboard/overview";
let h: ApiTestHarness;
let admin: TestSession;
let reader: TestSession;
let roleId: number;
let deptId: number;
let userId: string;

beforeAll(async () => {
  h = await createApiTestHarness({ seed: true });
  admin = await h.signIn("admin", "Admin123!");
  const dept = await admin.json("/api/departments", "POST", {
    name: "Overview",
    parentId: h.seeded!.rootDepartment.id,
  });
  expect(dept.status).toBe(201);
  deptId = ((await dept.json()) as { id: number }).id;
  const role = await admin.json("/api/roles", "POST", {
    name: "Dashboard reader",
    code: "dashboard_reader",
    dataScope: DATA_SCOPES.DEPT,
    permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
  });
  expect(role.status).toBe(201);
  roleId = roleItemSchema.parse(await role.json()).id;
  const account = await h.createUser({
    username: "overview",
    email: "overview@example.com",
    name: "Reader",
    password: "Password123!",
    deptId,
  });
  userId = account.id;
  expect((await admin.json("/api/users/" + userId, "PATCH", { roleIds: [roleId] })).status).toBe(
    200,
  );
  reader = await h.signIn("overview", "Password123!");
  await h.db
    .insert(schema.agentThreads)
    .values({ id: "private-thread", userId, deptId, agentId: "copilot", title: "Private" });
});

afterAll(async () => {
  await h?.dispose();
});

async function grant(...permissionCodes: PermissionCode[]) {
  const change = await admin.json("/api/roles/" + roleId, "PATCH", { permissionCodes });
  expect(change.status).toBe(200);
}

async function overview(session = reader, days?: 7 | 30) {
  const response = await session.request(days ? path + "?days=" + days : path);
  expect(response.status).toBe(200);
  return dashboardOverviewResponseSchema.parse(await response.json());
}

const hidden = {
  days: 7,
  users: null,
  agent: null,
  alerts24h: null,
  automations: null,
  trend: [],
  recentAudits: null,
  recentThreads: null,
};
const noAlerts = { failedJobs: null, failedLogins: null, deadLetterWebhooks: null };

it.each([
  [PERMISSIONS.SYSTEM_DEPT_LIST, {}],
  [PERMISSIONS.SYSTEM_USER_LIST, { users: { total: 1, disabled: 0, onlineSessions: null } }],
  [PERMISSIONS.MONITOR_JOB_LOG_LIST, { alerts24h: { ...noAlerts, failedJobs: 0 } }],
  [PERMISSIONS.SYSTEM_WEBHOOK_LIST, { alerts24h: { ...noAlerts, deadLetterWebhooks: 0 } }],
  [PERMISSIONS.AGENT_AUTOMATION_LIST, { automations: { enabledCount: 0 } }],
] as const)("exposes only dashboard sections granted by %s", async (permission, sections) => {
  await grant(permission);
  expect(await overview()).toEqual({ ...hidden, ...sections });
});

it("distinguishes unavailable metrics from zero for a single trend permission", async () => {
  await grant(PERMISSIONS.LOG_LOGIN_LIST);
  const result = await overview(reader, 30);
  expect(result.days).toBe(30);
  expect(result.alerts24h).toEqual({ ...noAlerts, failedLogins: 0 });
  expect(result.trend).toHaveLength(30);
  expect(result.trend[0]).toMatchObject({ logins: 0, audits: null, agentRuns: null });
  expect(result.recentAudits).toBeNull();
  expect(result.agent).toBeNull();
});

it("suppresses personal chat and automation sections during Impersonation", async () => {
  await grant(
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.AGENT_AUTOMATION_LIST,
    PERMISSIONS.SYSTEM_USER_LIST,
  );
  const personal = await overview();
  expect(personal.recentThreads?.map((thread) => thread.id)).toEqual(["private-thread"]);
  expect(personal.agent).toEqual({
    runs7d: null,
    failedRuns7d: null,
    tokens7d: null,
    pendingApprovals: 0,
  });
  expect(personal.automations).toEqual({ enabledCount: 0 });
  const operator = await h.signIn("admin", "Admin123!");
  expect(
    operator.applyResponse(await operator.json("/api/users/" + userId + "/impersonate", "POST"))
      .status,
  ).toBe(200);
  expect(await overview(operator)).toEqual({
    ...hidden,
    users: { total: 1, disabled: 0, onlineSessions: null },
  });
  expect((await operator.json("/api/sessions/stop-impersonating", "POST")).status).toBe(200);
});

it("isolates Users, Sessions, Agent Runs and token usage by Department and buckets trends at UTC midnight", async () => {
  await grant(
    PERMISSIONS.SYSTEM_USER_LIST,
    PERMISSIONS.MONITOR_ONLINE_LIST,
    PERMISSIONS.AGENT_RUN_LIST,
    PERMISSIONS.AGENT_METERING_LIST,
    PERMISSIONS.LOG_LOGIN_LIST,
    PERMISSIONS.LOG_AUDIT_LIST,
  );
  const root = h.seeded!.rootDepartment.id;
  const outside = await h.createUser({
    username: "outside",
    email: "outside@example.com",
    name: "Outside",
    password: "Password123!",
    deptId: root,
  });
  // Keep the window fixed even when the database writes straddle midnight.
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const now = new Date();
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const day = 86_400_000;
    const boundary = midnight - 2 * day;
    const dates = Array.from({ length: 7 }, (_, i) =>
      new Date(midnight - (6 - i) * day).toISOString().slice(0, 10),
    );
    const before = new Date(boundary - 1);
    const after = new Date(boundary);
    await h.db.insert(schema.sysLoginLogs).values(
      [before, after, after].map((createdAt) => ({
        username: "overview",
        status: "success" as const,
        createdAt,
      })),
    );
    await h.db.insert(schema.sysAuditLogs).values(
      [before, before, after].map((createdAt) => ({
        action: "dashboard.test",
        method: "POST",
        path,
        durationMs: 1,
        statusCode: 200,
        createdAt,
      })),
    );
    await h.db.insert(schema.agentRuns).values([
      { runId: "first", userId, deptId, status: "failed", startedAt: boundary - 1 },
      { runId: "second", userId, deptId, status: "completed", startedAt: boundary },
      { runId: "other", userId: outside.id, deptId: root, status: "failed", startedAt: boundary },
    ]);
    const metric = { day: dates[4]!, metricCode: "ai.tokens", costMicroUsd: 0n };
    await h.db.insert(schema.usageDailyRollups).values([
      { ...metric, userId, deptId, quantity: 17n },
      { ...metric, userId: outside.id, deptId: root, quantity: 600n },
    ]);
    const result = await overview();
    expect(result.users).toEqual({ total: 1, disabled: 0, onlineSessions: 1 });
    expect(result.agent).toEqual({ runs7d: 2, failedRuns7d: 1, tokens7d: 17, pendingApprovals: 0 });
    expect(result.recentThreads).toBeNull();
    expect(result.recentAudits?.length).toBeGreaterThan(0);
    expect(result.trend.map((point) => point.date)).toEqual(dates);
    // Today's sign-ins and administration writes belong to the harness.
    expect(
      result.trend.slice(0, 6).map(({ logins, audits, agentRuns }) => [logins, audits, agentRuns]),
    ).toEqual([
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [1, 2, 1],
      [2, 1, 1],
      [0, 0, 0],
    ]);
    expect(result.trend[6]?.agentRuns).toBe(0);

    // Keep the data unchanged while revoking access to each neighboring metric.
    await grant(PERMISSIONS.AGENT_METERING_LIST);
    expect(await overview()).toEqual({
      ...hidden,
      agent: { runs7d: null, failedRuns7d: null, tokens7d: 17, pendingApprovals: null },
    });

    await grant(PERMISSIONS.AGENT_RUN_LIST);
    const runs = await overview();
    expect(runs.agent).toEqual({ runs7d: 2, failedRuns7d: 1, tokens7d: null, pendingApprovals: 0 });
    expect(runs.trend).toEqual(
      dates.map((date, index) => ({
        date,
        agentRuns: index === 3 || index === 4 ? 1 : 0,
        logins: null,
        audits: null,
      })),
    );
    expect(runs.recentAudits).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
