import { describe, expect, it } from "vitest";

import {
  AGENT_PAGE_CONTEXT_MAX_BYTES,
  AGENT_PAGE_CONTEXT_MAX_FILTERS,
  AGENT_PAGE_CONTEXT_MAX_FILTER_VALUE_LENGTH,
  AGENT_PAGE_CONTEXT_MAX_SELECTED_ID_LENGTH,
  AGENT_PAGE_CONTEXT_MAX_SELECTED_IDS,
  agentPageContextSchema,
} from "../../src";

describe("agentPageContextSchema", () => {
  it("accepts a valid allowlisted page context payload", () => {
    const input = {
      pageKey: "system.users",
      title: "Users",
      filters: { keyword: "alice", deptId: 3, activeOnly: true },
      selectedIds: ["u-1", "u-2"],
    };
    expect(agentPageContextSchema.parse(input)).toEqual(input);
  });

  it("accepts minimal pageKey and title without optional fields", () => {
    expect(agentPageContextSchema.parse({ pageKey: "system.settings", title: "Settings" })).toEqual(
      { pageKey: "system.settings", title: "Settings" },
    );
  });

  it("rejects unknown fields to prevent privilege or prompt spoofing", () => {
    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        role: "super_admin",
      }).success,
    ).toBe(false);

    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        permissions: ["*"],
      }).success,
    ).toBe(false);
  });

  it("rejects invalid pageKey or empty/overlong title", () => {
    for (const pageKey of ["", "System.Users", "1bad", "bad key", "a".repeat(65)]) {
      expect(agentPageContextSchema.safeParse({ pageKey, title: "Users" }).success).toBe(false);
    }
    expect(
      agentPageContextSchema.safeParse({ pageKey: "system.users", title: "   " }).success,
    ).toBe(false);
    expect(
      agentPageContextSchema.safeParse({ pageKey: "system.users", title: "x".repeat(121) }).success,
    ).toBe(false);
  });

  it("rejects oversized filters count, keys, or values", () => {
    const tooManyFilters = Object.fromEntries(
      Array.from({ length: AGENT_PAGE_CONTEXT_MAX_FILTERS + 1 }, (_, i) => [`k${i}`, "v"]),
    );
    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        filters: tooManyFilters,
      }).success,
    ).toBe(false);

    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        filters: { keyword: "x".repeat(AGENT_PAGE_CONTEXT_MAX_FILTER_VALUE_LENGTH + 1) },
      }).success,
    ).toBe(false);

    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        filters: { "bad key": "x" },
      }).success,
    ).toBe(false);

    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        filters: { nested: { a: 1 } },
      }).success,
    ).toBe(false);
  });

  it("rejects oversized selectedIds count or element length", () => {
    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        selectedIds: Array.from(
          { length: AGENT_PAGE_CONTEXT_MAX_SELECTED_IDS + 1 },
          (_, i) => `${i}`,
        ),
      }).success,
    ).toBe(false);

    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        selectedIds: ["x".repeat(AGENT_PAGE_CONTEXT_MAX_SELECTED_ID_LENGTH + 1)],
      }).success,
    ).toBe(false);

    expect(
      agentPageContextSchema.safeParse({
        pageKey: "system.users",
        title: "Users",
        selectedIds: [""],
      }).success,
    ).toBe(false);
  });

  it("rejects payloads exceeding the maximum UTF-8 byte budget", () => {
    const selectedIds = Array.from({ length: 40 }, () => "中".repeat(40));
    const payload = { pageKey: "system.users", title: "用户管理", selectedIds };
    expect(new TextEncoder().encode(JSON.stringify(payload)).byteLength).toBeGreaterThan(
      AGENT_PAGE_CONTEXT_MAX_BYTES,
    );
    expect(agentPageContextSchema.safeParse(payload).success).toBe(false);
  });
});
