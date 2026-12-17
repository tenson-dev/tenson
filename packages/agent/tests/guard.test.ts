import { chat, streamToText } from "@tanstack/ai";
import { PERMISSIONS } from "@workspace/shared";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import {
  type AgentAuthContext,
  defineAgentProfile,
  defineAgentTool,
  ToolRegistry,
} from "../src/server";
import { fakeText } from "../src/testing";

const permission = PERMISSIONS.SYSTEM_USER_LIST;
const config = {
  permission,
  riskLevel: "read",
  description: "Find a User",
  inputSchema: z.object({}),
} as const;
const execute = vi.fn(() => "allowed");
const server = defineAgentTool({ ...config, name: "findUser" }).server(execute);
const client = defineAgentTool({ ...config, name: "showUser" }).client();
const registry = new ToolRegistry(defineAgentProfile({ id: "assistant", tools: [server, client] }));
const auth: AgentAuthContext = {
  userId: "user",
  deptId: null,
  deptPath: null,
  permissions: [permission],
  dataScopes: [],
};

async function run(allowed: boolean) {
  const context = allowed ? auth : { ...auth, apiKeyId: "restricted", permissions: [] };
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        { name: "findUser", input: {} },
        { name: "showUser", input: {} },
      ],
    },
    { text: "Done" },
  ]);
  // Deliberately pass the unpruned set to exercise the final guard independently of discovery.
  return streamToText(
    chat({
      adapter,
      threadId: "guard",
      messages: [{ role: "user", content: "Show" }],
      context,
      tools: [server.tool, client.tool],
      middleware: [registry.guard(context)],
    }),
  );
}

it("prunes the effective Permission subset and denies forged server and client calls even if discovery is bypassed", async () => {
  expect(registry.tools(auth).map((tool) => tool.name)).toEqual(["findUser", "showUser"]);
  expect(registry.tools({ ...auth, permissions: [] })).toEqual([]);
  const denied = await run(false);
  expect(execute).not.toHaveBeenCalled();
  expect(denied.text).toBe("Done");
  expect(JSON.stringify(denied.chunks)).not.toContain("showUser");
  const allowed = await run(true);
  expect(execute).toHaveBeenCalledOnce();
  expect(JSON.stringify(allowed.chunks)).toContain("showUser");
});
