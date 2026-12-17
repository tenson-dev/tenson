import {
  type AnyTool,
  type ChatMiddleware,
  type SchemaInput,
  type ToolExecuteFunction,
  toolDefinition,
} from "@tanstack/ai";
import type { AuditLogPayload } from "@workspace/db";
import type { AuthzSnapshot, PermissionCode } from "@workspace/shared";

import { approvalSchema } from "../interrupts";
import type { AgentForm } from "./forms";

export type AgentAuthContext = Pick<
  AuthzSnapshot,
  "userId" | "deptId" | "deptPath" | "permissions" | "dataScopes"
> & {
  impersonatedBy?: string | null;
  apiKeyId?: string;
  tenantId?: string;
  sessionId?: string;
  ip?: string | null;
  recordCommitted?: (toolCallId: string, diff: AuditLogPayload) => void;
};

interface Policy {
  permission: PermissionCode;
  riskLevel: "read" | "write" | "destructive";
  auditAction?: string;
  authorizeApproval?: (
    auth: AgentAuthContext,
    args: unknown,
    original: unknown,
  ) => Promise<boolean>;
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
    inputSchema: Input;
    outputSchema?: Output;
    resultMetadataSchema?: Metadata;
  },
) {
  const { permission, riskLevel, authorizeApproval, auditAction, ...config } = options;
  const definition = toolDefinition({
    ...config,
    ...(riskLevel === "read"
      ? { needsApproval: false as const }
      : { needsApproval: true as const, approvalSchema }),
  });
  return {
    server(execute: ToolExecuteFunction<Input, Output, AgentAuthContext, Metadata>) {
      return {
        permission,
        riskLevel,
        authorizeApproval,
        auditAction,
        tool: definition.server<AgentAuthContext>(execute),
      };
    },
    client() {
      return { permission, riskLevel, tool: definition.client() };
    },
  };
}

export interface AgentProfile {
  id: string;
  tools: readonly (Policy & { tool: AnyTool })[];
  systemPrompts?: string[];
  forms?: readonly AgentForm[];
  stopAfterWrite?: boolean;
}
export function defineAgentProfile<const Profile extends AgentProfile>(profile: Profile): Profile {
  if (new Set(profile.tools.map((entry) => entry.tool.name)).size !== profile.tools.length)
    throw new Error("Duplicate tool name");
  return profile;
}

export class ToolRegistry {
  constructor(private readonly profile: AgentProfile) {}
  allowed(auth: AgentAuthContext, name: string) {
    const entry = this.profile.tools.find((item) => item.tool.name === name);
    // The host supplies the effective snapshot, already intersected for API Keys.
    if (!entry || !auth.permissions.includes(entry.permission)) return;
    if (entry.riskLevel !== "read" && (auth.impersonatedBy || !entry.tool.needsApproval)) return;
    return entry;
  }
  tools(auth: AgentAuthContext) {
    return this.profile.tools
      .filter(({ tool }) => this.allowed(auth, tool.name))
      .map((entry) => entry.tool);
  }
  guard(auth: AgentAuthContext): ChatMiddleware {
    const denied = new Set<string>();
    return {
      name: "permission-guard",
      onGuardToolCall: (_, call) => {
        if (!this.allowed(auth, call.toolName))
          return { type: "skip", result: { error: "FORBIDDEN" } };
      },
      // A model can hallucinate even a pruned tool. Unknown tools never reach
      // SDK execution hooks; don't send their preliminary events to the browser.
      onChunk: (_, chunk) => {
        if (chunk.type === "TOOL_CALL_START" && !this.allowed(auth, chunk.toolCallName))
          denied.add(chunk.toolCallId);
        if ("toolCallId" in chunk && chunk.toolCallId && denied.has(chunk.toolCallId)) return null;
      },
    };
  }
}
