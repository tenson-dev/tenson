import type { Database } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { describe, expect, it, vi } from "vitest";

import { buildUtcDaySeries, createDashboardService } from "../../../src/modules/dashboard/service";

function makeActor(overrides: Partial<AuthzSnapshot> = {}): AuthzSnapshot {
  return {
    userId: "user-1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: ["member"],
    permissions: [],
    dataScopes: [],
    ...overrides,
  };
}

describe("Dashboard overview service", () => {
  it("builds contiguous UTC date labels ending on the requested day", () => {
    const series = buildUtcDaySeries(7, new Date("2026-04-15T18:30:00.000Z"));
    expect(series).toEqual([
      "2026-04-09",
      "2026-04-10",
      "2026-04-11",
      "2026-04-12",
      "2026-04-13",
      "2026-04-14",
      "2026-04-15",
    ]);
  });

  it("returns empty/null sections without hitting the database when the actor holds no permissions", async () => {
    const select = vi.fn();
    const db = { select } as unknown as Database;
    const service = createDashboardService(db);

    const result = await service.getOverview(makeActor(), {
      days: 7,
      impersonated: false,
      now: new Date("2026-04-15T10:00:00.000Z"),
    });

    expect(select).not.toHaveBeenCalled();
    expect(result).toEqual({
      days: 7,
      users: null,
      agent: null,
      alerts24h: null,
      automations: null,
      trend: [],
      recentAudits: null,
      recentThreads: null,
    });
  });

  it("suppresses personal chat threads, approvals, and automations during impersonation", async () => {
    const select = vi.fn();
    const db = { select } as unknown as Database;
    const service = createDashboardService(db);

    const result = await service.getOverview(
      makeActor({
        permissions: ["agent:chat", "agent:automation:list"],
      }),
      {
        days: 7,
        impersonated: true,
        now: new Date("2026-04-15T10:00:00.000Z"),
      },
    );

    expect(select).not.toHaveBeenCalled();
    expect(result.agent).toBeNull();
    expect(result.automations).toBeNull();
    expect(result.recentThreads).toBeNull();
  });
});
