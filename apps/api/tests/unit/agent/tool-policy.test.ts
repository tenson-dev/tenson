import { defineAgentTool } from "@tenson/agent/server";
import { PERMISSIONS } from "@tenson/shared";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { applyAutomationToolPolicy } from "../../../src/modules/agent/policy/tool-policy";

const fakeRuntime = {
  db: {} as never,
  authzService: {} as never,
};

describe("applyAutomationToolPolicy", () => {
  const readTool = defineAgentTool({
    name: "readStats",
    description: "Read stats",
    permission: PERMISSIONS.SYSTEM_USER_LIST,
    riskLevel: "read",
    cache: true,
    inputSchema: z.strictObject({}),
  }).server(() => ({ ok: true }));

  const chatOnlyTool = defineAgentTool({
    name: "chatExport",
    description: "Interactive export",
    permission: PERMISSIONS.SYSTEM_USER_LIST,
    riskLevel: "read",
    modes: ["chat"],
    inputSchema: z.strictObject({}),
  }).server(() => ({ ok: true }));

  const writeTool = defineAgentTool({
    name: "mutateThing",
    description: "Write mutation",
    permission: PERMISSIONS.SYSTEM_USER_UPDATE,
    riskLevel: "write",
    inputSchema: z.strictObject({}),
  }).server(() => ({ ok: true }));

  const destructiveTool = defineAgentTool({
    name: "deleteThing",
    description: "Destructive mutation",
    permission: PERMISSIONS.SYSTEM_USER_DELETE,
    riskLevel: "destructive",
    inputSchema: z.strictObject({}),
  }).server(() => ({ ok: true }));

  const clientTool = defineAgentTool({
    name: "openPage",
    description: "Navigate in browser",
    permission: PERMISSIONS.SYSTEM_USER_LIST,
    riskLevel: "read",
    inputSchema: z.strictObject({}),
  }).client();

  const entries = [readTool, chatOnlyTool, writeTool, destructiveTool, clientTool];
  const builtinToolNames = new Set(entries.map((entry) => entry.tool.name));

  it("passes tools through unchanged when no automation policy is active", () => {
    const result = applyAutomationToolPolicy(fakeRuntime, entries, {
      slug: "copilot",
      builtinToolNames,
    });
    expect(result).toHaveLength(entries.length);
    expect(result[0]?.cache).toBe(true);
  });

  it("excludes chat-only, client, and non-read tools in read_only automation mode", () => {
    const result = applyAutomationToolPolicy(fakeRuntime, entries, {
      slug: "copilot",
      builtinToolNames,
      policy: { accessLevel: "read_only" },
    });
    expect(result.map((entry) => entry.tool.name)).toEqual(["readStats"]);
    expect(result[0]?.cache).toBe(false);
  });

  it("marks write tools automatic in auto_write mode while keeping destructive tools gated unless granted", () => {
    const autoWrite = applyAutomationToolPolicy(fakeRuntime, entries, {
      slug: "copilot",
      builtinToolNames,
      policy: { accessLevel: "auto_write", grantedTools: [] },
    });
    expect(autoWrite.map((entry) => [entry.tool.name, Boolean(entry.automatic)])).toEqual([
      ["readStats", false],
      ["mutateThing", true],
      ["deleteThing", false],
    ]);

    const grantedDestructive = applyAutomationToolPolicy(fakeRuntime, entries, {
      slug: "copilot",
      builtinToolNames,
      policy: {
        accessLevel: "confirm",
        grantedTools: ["deleteThing"],
        onAccessLost: vi.fn(),
      },
    });
    expect(grantedDestructive.map((entry) => [entry.tool.name, Boolean(entry.automatic)])).toEqual([
      ["readStats", false],
      ["mutateThing", false],
      ["deleteThing", true],
    ]);
  });
});
