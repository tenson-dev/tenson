import { chat, streamToText } from "@tanstack/ai";
import { PERMISSIONS } from "@tenson/shared";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  type AgentAuthContext,
  defineAgentProfile,
  defineAgentTool,
  supportsExecutionMode,
  ToolRegistry,
} from "../../src/server";
import type { GuardViolation } from "../../src/server/evaluators/rules";
import { fakeText } from "../../src/testing";

const baseAuth: AgentAuthContext = {
  userId: "user-1",
  deptId: 1,
  deptPath: "1",
  deptName: "HQ",
  isSuperAdmin: false,
  roleIds: [1],
  roleCodes: ["ops"],
  permissions: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_UPDATE],
  dataScopes: [],
};

describe("declarative AgentToolPolicy", () => {
  it("enforces execution modes declaratively for server and client tools", () => {
    const serverDefault = defineAgentTool({
      name: "serverDefault",
      description: "Default server tool",
      permission: PERMISSIONS.SYSTEM_USER_LIST,
      riskLevel: "read",
      inputSchema: z.strictObject({}),
    }).server(() => ({ ok: true }));

    const chatOnlyServer = defineAgentTool({
      name: "chatOnlyServer",
      description: "Chat only tool",
      permission: PERMISSIONS.SYSTEM_USER_LIST,
      riskLevel: "read",
      modes: ["chat"],
      inputSchema: z.strictObject({}),
    }).server(() => ({ ok: true }));

    const clientTool = defineAgentTool({
      name: "clientNav",
      description: "Client tool",
      permission: PERMISSIONS.SYSTEM_USER_LIST,
      riskLevel: "read",
      inputSchema: z.strictObject({}),
    }).client();

    expect(supportsExecutionMode(serverDefault, "chat")).toBe(true);
    expect(supportsExecutionMode(serverDefault, "automation")).toBe(true);
    expect(supportsExecutionMode(serverDefault, "delegation")).toBe(true);

    expect(supportsExecutionMode(chatOnlyServer, "chat")).toBe(true);
    expect(supportsExecutionMode(chatOnlyServer, "automation")).toBe(false);
    expect(supportsExecutionMode(chatOnlyServer, "delegation")).toBe(false);

    expect(supportsExecutionMode(clientTool, "chat")).toBe(true);
    expect(supportsExecutionMode(clientTool, "automation")).toBe(false);
    expect(supportsExecutionMode(clientTool, "delegation")).toBe(false);
  });

  it("collects deduplicated promptGuidance only for authorized tools in matching execution mode", () => {
    const sharedGuidance = (mode: string) =>
      mode === "chat" ? "Always confirm before mutating." : undefined;

    const first = defineAgentTool({
      name: "toolOne",
      description: "First tool",
      permission: PERMISSIONS.SYSTEM_USER_UPDATE,
      riskLevel: "write",
      promptGuidance: sharedGuidance,
      inputSchema: z.strictObject({}),
    }).server(() => ({ ok: true }));

    const second = defineAgentTool({
      name: "toolTwo",
      description: "Second tool",
      permission: PERMISSIONS.SYSTEM_USER_UPDATE,
      riskLevel: "write",
      promptGuidance: sharedGuidance,
      inputSchema: z.strictObject({}),
    }).server(() => ({ ok: true }));

    const readOnlyTool = defineAgentTool({
      name: "readTool",
      description: "Read tool",
      permission: PERMISSIONS.SYSTEM_USER_LIST,
      riskLevel: "read",
      promptGuidance: "Read guidance",
      inputSchema: z.strictObject({}),
    }).server(() => ({ ok: true }));

    const registry = new ToolRegistry(
      defineAgentProfile({ id: "ops", tools: [first, second, readOnlyTool] }),
    );

    expect(registry.promptGuidance(baseAuth, "chat")).toEqual([
      "Always confirm before mutating.",
      "Read guidance",
    ]);
    expect(registry.promptGuidance(baseAuth, "automation")).toEqual(["Read guidance"]);
    expect(
      registry.promptGuidance({ ...baseAuth, permissions: [PERMISSIONS.SYSTEM_USER_LIST] }, "chat"),
    ).toEqual(["Read guidance"]);
    expect(registry.promptGuidance({ ...baseAuth, permissions: [] }, "chat")).toEqual([]);
  });

  it("guards skill-bound tools generically via skillBinding without hardcoded tool names", async () => {
    const execute = vi.fn(() => ({ ran: true }));
    const customRunner = defineAgentTool({
      name: "executeBundleStep",
      description: "Run a script declared in a loaded skill",
      permission: PERMISSIONS.SYSTEM_USER_LIST,
      riskLevel: "read",
      skillBinding: { slugField: "bundleSlug", enablesScripts: true },
      inputSchema: z.strictObject({ bundleSlug: z.string() }),
    }).server(execute);

    const registry = new ToolRegistry(defineAgentProfile({ id: "ops", tools: [customRunner] }));

    expect(registry.supportsSkillScripts(baseAuth)).toBe(true);
    expect(registry.supportsSkillScripts({ ...baseAuth, permissions: [] })).toBe(false);

    const violations = new Set<GuardViolation>();
    const blockedAdapter = fakeText();
    blockedAdapter.setResponses([
      { toolCalls: [{ name: "executeBundleStep", input: { bundleSlug: "audit-flow" } }] },
      { text: "Done" },
    ]);
    await streamToText(
      chat({
        adapter: blockedAdapter,
        threadId: "skill-binding-blocked",
        messages: [{ role: "user", content: "Run" }],
        context: baseAuth,
        tools: [customRunner.tool],
        middleware: [registry.guard(baseAuth, new Set(["audit-flow"]), violations, new Set())],
      }),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(violations.has("skill")).toBe(true);

    const allowedAdapter = fakeText();
    allowedAdapter.setResponses([
      { toolCalls: [{ name: "executeBundleStep", input: { bundleSlug: "audit-flow" } }] },
      { text: "Done" },
    ]);
    await streamToText(
      chat({
        adapter: allowedAdapter,
        threadId: "skill-binding-allowed",
        messages: [{ role: "user", content: "Run" }],
        context: baseAuth,
        tools: [customRunner.tool],
        middleware: [
          registry.guard(baseAuth, new Set(["audit-flow"]), new Set(), new Set(["audit-flow"])),
        ],
      }),
    );
    expect(execute).toHaveBeenCalledOnce();
  });
});
