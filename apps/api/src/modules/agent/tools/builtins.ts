import {
  defineAgentTool,
  threadOwner,
  attachmentToolPolicy,
  type AgentForm,
  type AgentToolEntry,
} from "@tenson/agent/server";
import { schema } from "@tenson/db";
import { PERMISSIONS, userListNavigation } from "@tenson/shared";
import { z } from "zod";

import { automationTools } from "../automations/tools";
import type { AgentServices } from "../chat/runtime";
import { customToolProviders, loadCustomTools, type CustomAgentToolProvider } from "./custom-tools";
import { departmentAudit, reviewPolicy } from "./department-audit";
import { jobNoticeTools } from "./job-notice-tools";
import { systemReadonlyTools } from "./system-tools";
import { userStatusTools } from "./user-status";

const reservedToolNames = new Set<string>([...attachmentToolPolicy.names, reviewPolicy.name]);

export function mergeAgentToolBundles(
  core: { tools: readonly AgentToolEntry[]; forms: readonly AgentForm[] },
  custom: { tools: readonly AgentToolEntry[]; forms: readonly AgentForm[] },
): { tools: AgentToolEntry[]; forms: AgentForm[] } {
  const seen = new Set<string>();
  const tools: AgentToolEntry[] = [];
  for (const entry of [...core.tools, ...custom.tools]) {
    if (seen.has(entry.tool.name) || reservedToolNames.has(entry.tool.name)) {
      throw new Error(`Duplicate or reserved agent tool name: ${entry.tool.name}`);
    }
    seen.add(entry.tool.name);
    tools.push(entry);
  }
  return { tools, forms: [...core.forms, ...custom.forms] };
}

export function builtinTools(
  runtime: AgentServices,
  agentId: string,
  providers: readonly CustomAgentToolProvider[] = customToolProviders,
) {
  const countMyConversations = defineAgentTool({
    name: "countMyConversations",
    description: "Count the current User's conversations with this agent, including this one.",
    permission: PERMISSIONS.AGENT_CHAT,
    riskLevel: "read",
    inputSchema: z.strictObject({}),
    outputSchema: z.object({ count: z.int().nonnegative() }),
  }).server(async (_, { context }) => ({
    count: await runtime.db.$count(schema.agentThreads, threadOwner({ ...context, agentId })),
  }));
  const status = userStatusTools(runtime);
  const jobNotice = jobNoticeTools(runtime);
  const systemTools = systemReadonlyTools(runtime);
  const openUsers = defineAgentTool({
    ...userListNavigation,
    permission: PERMISSIONS.SYSTEM_USER_LIST,
    riskLevel: "read",
  }).client();

  const coreTools: AgentToolEntry[] = [
    countMyConversations,
    openUsers,
    ...status.tools,
    ...jobNotice.tools,
    ...automationTools(runtime),
    ...departmentAudit(runtime),
    ...systemTools.tools,
  ];
  return mergeAgentToolBundles(
    { tools: coreTools, forms: status.forms },
    loadCustomTools(runtime, agentId, providers),
  );
}

export function builtinPolicies(
  runtime: AgentServices,
  providers: readonly CustomAgentToolProvider[] = customToolProviders,
) {
  const { tools } = builtinTools(runtime, "copilot", providers);
  return new Map([
    ...tools.map(
      (entry) =>
        [entry.tool.name, [entry.permission, ...(entry.additionalPermissions ?? [])]] as const,
    ),
    ...attachmentToolPolicy.names.map(
      (name) =>
        [
          name,
          [attachmentToolPolicy.permission, ...attachmentToolPolicy.additionalPermissions],
        ] as const,
    ),
    [reviewPolicy.name, [reviewPolicy.permission]] as const,
  ]);
}
