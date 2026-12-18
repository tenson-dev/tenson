import {
  type AnyTool,
  type ChatMiddleware,
  type DefinedAgent,
  DISCOVERY_TOOL_NAME,
  type SchemaInput,
  type ToolExecuteFunction,
  toolDefinition,
} from "@tanstack/ai";
import type { AuditLogPayload } from "@workspace/db";
import type { AuthzSnapshot, PermissionCode } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";

import { approvalSchema } from "../interrupts";
import type { GuardViolation } from "./evaluators/rules";
import type { AgentForm } from "./forms";
import type { AgentRun } from "./observability/score-bridge";
import type { SkillMode } from "./skills";

export type AgentAuthContext = AuthzSnapshot & {
  preferences?: RegionalPreferences;
  skipEval?: boolean;
  agentRun?: AgentRun;
  observeUser?: (id: string) => void;
  observeDepartment?: (id: number) => void;
  requestedAt?: number;
  impersonatedBy?: string | null;
  apiKeyId?: string;
  tenantId?: string;
  sessionId?: string;
  ip?: string | null;
  recordCommitted?: (toolCallId: string, diff: AuditLogPayload) => void;
};

export interface AgentToolPolicy {
  permission: PermissionCode;
  riskLevel: "read" | "write" | "destructive";
  auditAction?: string;
  authorizeApproval?: (
    auth: AgentAuthContext,
    args: unknown,
    original: unknown,
  ) => Promise<boolean>;
  additionalPermissions?: readonly PermissionCode[];
  cache?: boolean;
}

export type AgentToolEntry = AgentToolPolicy & { tool: AnyTool };
export function defineAgentTool<
  const Name extends string,
  Input extends SchemaInput,
  Output extends SchemaInput | undefined = undefined,
  Metadata extends SchemaInput | undefined = undefined,
>(
  options: AgentToolPolicy & {
    name: Name;
    description: string;
    lazy?: boolean;
    inputSchema: Input;
    outputSchema?: Output;
    resultMetadataSchema?: Metadata;
  },
) {
  const {
    permission,
    riskLevel,
    additionalPermissions,
    cache,
    authorizeApproval,
    auditAction,
    ...config
  } = options;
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
  tools: readonly AgentToolEntry[];
  systemPrompts?: string[];
  forms?: readonly AgentForm[];
  stopAfterWrite?: boolean;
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
  allowed(auth: AgentAuthContext, name: string) {
    const entry = this.profile.tools.find((item) => item.tool.name === name);
    // The host supplies the effective snapshot, already intersected for API Keys.
    if (!entry || !auth.permissions.includes(entry.permission)) return;
    if (entry.additionalPermissions?.some((code) => !auth.permissions.includes(code))) return;
    if (entry.riskLevel !== "read" && (auth.impersonatedBy || !entry.tool.needsApproval)) return;
    return entry;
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
  guard(
    auth: AgentAuthContext,
    skills: ReadonlySet<string> = new Set(),
    violations?: Set<GuardViolation>,
  ): ChatMiddleware {
    const denied = new Set<string>();
    const authorizedSkills = new Set<string>();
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
        if (call.toolName === "load_skill") {
          const name = (call.args as { name?: unknown } | null)?.name;
          if (typeof name === "string" && skills.has(name)) {
            authorizedSkills.add(call.toolCallId);
            return;
          }
        } else if (allowed(call.toolName)) return;
        violations?.add(call.toolName === "load_skill" ? "skill" : "permission");
        return { type: "skip", result: { error: "FORBIDDEN" } };
      },
      // The SDK rejects unknown Skill names during enum validation, before onGuardToolCall.
      onToolPhaseComplete(_, { results }) {
        if (
          results.some(
            (call) => call.toolName === "load_skill" && !authorizedSkills.has(call.toolCallId),
          )
        )
          violations?.add("skill");
      },
      // A model can hallucinate even a pruned tool. Unknown tools never reach
      // SDK execution hooks; don't send their preliminary events to the browser.
      onChunk: (_, chunk) => {
        if (chunk.type === "TOOL_CALL_START" && !allowed(chunk.toolCallName)) {
          violations?.add(chunk.toolCallName === "load_skill" ? "skill" : "permission");
          denied.add(chunk.toolCallId);
        }
        if ("toolCallId" in chunk && chunk.toolCallId && denied.has(chunk.toolCallId)) return null;
      },
    };
  }
}
