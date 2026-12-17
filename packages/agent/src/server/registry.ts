import {
  type AnyTool,
  type ChatMiddleware,
  type DefinedAgent,
  DISCOVERY_TOOL_NAME,
  type SchemaInput,
  type ToolExecuteFunction,
  toolDefinition,
} from "@tanstack/ai";
import type { AuthzSnapshot, PermissionCode } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import { z } from "zod";

import type { SkillMode } from "./skills";

export type AgentAuthContext = AuthzSnapshot & {
  preferences?: RegionalPreferences;
  requestedAt?: number;
  impersonatedBy?: string | null;
  apiKeyId?: string;
  tenantId?: string;
};

interface Policy {
  permission: PermissionCode;
  riskLevel: "read" | "write" | "destructive";
  additionalPermissions?: readonly PermissionCode[];
  cache?: boolean;
}
export function defineAgentTool<
  const Name extends string,
  Input extends SchemaInput,
  Output extends SchemaInput | undefined = undefined,
  Metadata extends SchemaInput | undefined = undefined,
>(
  options: Policy & {
    name: Name;
    description: string;
    lazy?: boolean;
    inputSchema: Input;
    outputSchema?: Output;
    resultMetadataSchema?: Metadata;
  },
) {
  const { permission, riskLevel, additionalPermissions, cache, ...config } = options;
  const definition = toolDefinition({
    ...config,
    ...(riskLevel === "read"
      ? { needsApproval: false as const }
      : { needsApproval: true as const, approvalSchema: z.object({ approved: z.boolean() }) }),
  });
  return {
    server(execute: ToolExecuteFunction<Input, Output, AgentAuthContext, Metadata>) {
      return {
        permission,
        riskLevel,
        additionalPermissions,
        cache,
        tool: definition.server<AgentAuthContext>(execute),
      };
    },
    client() {
      return { permission, riskLevel, additionalPermissions, tool: definition.client() };
    },
  };
}

export interface AgentProfile {
  id: string;
  tools: readonly (Policy & { tool: AnyTool })[];
  systemPrompts?: string[];
  skills?: SkillMode;
  subagents?: readonly { permission: PermissionCode; agent: DefinedAgent }[];
}
export function defineAgentProfile<const Profile extends AgentProfile>(profile: Profile): Profile {
  const names = [
    DISCOVERY_TOOL_NAME,
    "load_skill",
    ...profile.tools.map((entry) => entry.tool.name),
    ...(profile.subagents ?? []).map(({ agent }) => agent.name),
  ];
  if (new Set(names).size !== names.length) throw new Error("Duplicate tool name");
  return profile;
}

export class ToolRegistry {
  constructor(private readonly profile: AgentProfile) {}
  private allowed(auth: AgentAuthContext, name: string) {
    const entry = this.profile.tools.find((item) => item.tool.name === name);
    // The host supplies the effective snapshot, already intersected for API Keys.
    return (
      entry &&
      auth.permissions.includes(entry.permission) &&
      (entry.additionalPermissions ?? []).every((code) => auth.permissions.includes(code)) &&
      (!auth.impersonatedBy || entry.riskLevel === "read")
    );
  }
  tools(auth: AgentAuthContext) {
    return this.profile.tools
      .filter(({ tool }) => this.allowed(auth, tool.name))
      .map((entry) => entry.tool);
  }
  subagents(auth: AgentAuthContext) {
    return (this.profile.subagents ?? [])
      .filter(({ permission }) => auth.permissions.includes(permission))
      .map(({ agent }) => agent);
  }
  cachedTools(auth: AgentAuthContext) {
    return this.profile.tools
      .filter(
        ({ tool, cache, riskLevel }) =>
          cache && riskLevel === "read" && this.allowed(auth, tool.name),
      )
      .map(({ tool }) => tool.name);
  }
  guard(auth: AgentAuthContext, skills: ReadonlySet<string> = new Set()): ChatMiddleware {
    const denied = new Set<string>();
    const agents = this.subagents(auth);
    const lazy = this.tools(auth).some((tool) => tool.lazy);
    const allowed = (name: string) => {
      if (name === DISCOVERY_TOOL_NAME) return lazy;
      if (name === "load_skill") return skills.size > 0;
      return this.allowed(auth, name) || agents.some((agent) => agent.name === name);
    };
    return {
      name: "permission-guard",
      onGuardToolCall: (_, call) => {
        if (
          !allowed(call.toolName) ||
          (call.toolName === "load_skill" && !skills.has((call.args as { name: string }).name))
        )
          return { type: "skip", result: { error: "FORBIDDEN" } };
      },
      // A model can hallucinate even a pruned tool. Unknown tools never reach
      // SDK execution hooks; don't send their preliminary events to the browser.
      onChunk: (_, chunk) => {
        if (chunk.type === "TOOL_CALL_START" && !allowed(chunk.toolCallName))
          denied.add(chunk.toolCallId);
        if ("toolCallId" in chunk && chunk.toolCallId && denied.has(chunk.toolCallId)) return null;
      },
    };
  }
}
