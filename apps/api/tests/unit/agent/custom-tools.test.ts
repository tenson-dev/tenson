import { defineAgentTool, defineFormInterrupt, type AgentForm } from "@tenson/agent/server";
import { PERMISSIONS } from "@tenson/shared";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { AgentServices } from "../../../src/modules/agent/chat/runtime";
import { builtinPolicies, builtinTools } from "../../../src/modules/agent/tools/builtins";
import type { CustomAgentToolProvider } from "../../../src/modules/agent/tools/custom-tools";

const fakeRuntime = {
  jobsModule: { service: {} },
} as unknown as AgentServices;

describe("custom Agent tool extension point", () => {
  const customTool = defineAgentTool({
    name: "lookupCustomEntity",
    description: "Look up a downstream business record within Data Scope.",
    permission: PERMISSIONS.SYSTEM_USER_LIST,
    additionalPermissions: [PERMISSIONS.SYSTEM_ROLE_LIST],
    riskLevel: "read",
    inputSchema: z.strictObject({ id: z.string().min(1) }),
  }).server(() => ({ ok: true }));

  const customFormDef = defineFormInterrupt({
    id: "customEntityForm",
    payloadSchema: z.object({ options: z.array(z.string()) }),
    responseSchema: z.object({ choice: z.string() }),
  });

  const customForm: AgentForm = {
    definition: customFormDef,
    toolName: customTool.tool.name,
    request: () => undefined,
    accepts: () => true,
  };

  it("merges downstream tools and forms into builtinTools and exposes their permissions in builtinPolicies", () => {
    const provider: CustomAgentToolProvider = () => ({
      tools: [customTool],
      forms: [customForm],
    });

    const merged = builtinTools(fakeRuntime, "copilot", [provider]);
    expect(merged.tools.some((entry) => entry.tool.name === "lookupCustomEntity")).toBe(true);
    expect(merged.forms.some((form) => form.toolName === "lookupCustomEntity")).toBe(true);

    const policies = builtinPolicies(fakeRuntime, [provider]);
    expect(policies.get("lookupCustomEntity")).toEqual([
      PERMISSIONS.SYSTEM_USER_LIST,
      PERMISSIONS.SYSTEM_ROLE_LIST,
    ]);
  });

  it("rejects custom tools that duplicate built-in or reserved tool names", () => {
    const duplicateBuiltin: CustomAgentToolProvider = () => ({
      tools: [
        defineAgentTool({
          name: "countMyConversations",
          description: "Conflicting built-in tool name",
          permission: PERMISSIONS.AGENT_CHAT,
          riskLevel: "read",
          inputSchema: z.strictObject({}),
        }).server(() => ({ ok: false })),
      ],
    });

    const duplicateReserved: CustomAgentToolProvider = () => ({
      tools: [
        defineAgentTool({
          name: "readAttachment",
          description: "Conflicting reserved attachment tool name",
          permission: PERMISSIONS.AGENT_CHAT,
          riskLevel: "read",
          inputSchema: z.strictObject({}),
        }).server(() => ({ ok: false })),
      ],
    });

    expect(() => builtinTools(fakeRuntime, "copilot", [duplicateBuiltin])).toThrow(
      /Duplicate or reserved agent tool name: countMyConversations/,
    );
    expect(() => builtinPolicies(fakeRuntime, [duplicateReserved])).toThrow(
      /Duplicate or reserved agent tool name: readAttachment/,
    );
  });
});
