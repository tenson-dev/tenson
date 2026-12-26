import {
  type AnyTool,
  type ChatMiddleware,
  type DefinedAgent,
  DISCOVERY_TOOL_NAME,
  type SchemaInput,
  type ToolExecuteFunction,
  toolDefinition,
} from "@tanstack/ai";
import type { AuditLogPayload } from "@tenson/db";
import type { AuthzSnapshot, PermissionCode } from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";

import { approvalSchema } from "../../interrupts";
import type { GuardViolation } from "../evaluators/rules";
import type { ToolEvidencePolicy } from "../execution/run-evidence";
import type { AgentForm } from "../interrupts/forms";
import type { AgentRun } from "../observability/score-bridge";

export type AgentAuthContext = AuthzSnapshot & {
  automationId?: number;
  automationTools?: Set<string>;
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

export type AgentExecutionMode = "chat" | "automation" | "delegation";

export interface ToolSkillBinding {
  readonly slugField: string;
  readonly enablesScripts?: boolean;
}

export interface AgentToolPolicy {
  evidence?: ToolEvidencePolicy;
  permission: PermissionCode;
  riskLevel: "read" | "write" | "destructive";
  auditAction?: string;
  // Keep the original approval contract for validation and any already interrupted call.
  automatic?: boolean;
  authorizeApproval?: (
    auth: AgentAuthContext,
    args: unknown,
    original: unknown,
  ) => Promise<boolean>;
  additionalPermissions?: readonly PermissionCode[];
  cache?: boolean;
  /** Execution modes where this tool may be exposed. Server tools default to all modes; client tools default to ["chat"]. */
  modes?: readonly AgentExecutionMode[];
  /** Marks a tool that requires an active Agent Skill whose slug is read from `slugField`. */
  skillBinding?: ToolSkillBinding;
  /** Operational guidance injected only when this tool is enabled and authorized for the current actor. */
  promptGuidance?: string | ((mode: AgentExecutionMode) => string | undefined);
}

export type AgentToolEntry = AgentToolPolicy & { tool: AnyTool };

export function supportsExecutionMode(entry: AgentToolEntry, mode: AgentExecutionMode): boolean {
  if (entry.modes) return entry.modes.includes(mode);
  if (mode !== "chat" && !entry.tool.execute) return false;
  return true;
}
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
    modes,
    skillBinding,
    evidence,
    promptGuidance,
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
        modes,
        skillBinding,
        evidence,
        promptGuidance,
        tool: definition.server<AgentAuthContext>(execute),
      };
    },
    client() {
      return {
        permission,
        riskLevel,
        additionalPermissions,
        modes: modes ?? (["chat"] as const),
        skillBinding,
        evidence,
        promptGuidance,
        tool: definition.client(),
      };
    },
  };
}

export interface AgentProfile {
  id: string;
  tools: readonly AgentToolEntry[];
  systemPrompts?: string[];
  forms?: readonly AgentForm[];
  stopAfterWrite?: boolean;
  subagents?: readonly { permission: PermissionCode; agent: DefinedAgent }[];
}
export function defineAgentProfile<const Profile extends AgentProfile>(profile: Profile): Profile {
  const names = [
    DISCOVERY_TOOL_NAME,
    "load_skill",
    "read_resource",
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
  automatic(auth: AgentAuthContext, name: string) {
    const entry = this.allowed(auth, name);
    if (auth.automationId !== undefined && entry?.automatic && entry.riskLevel !== "read")
      return entry;
  }
  tools(auth: AgentAuthContext) {
    return this.profile.tools
      .filter(({ tool }) => this.allowed(auth, tool.name))
      .map((entry) =>
        this.automatic(auth, entry.tool.name)
          ? { ...entry.tool, needsApproval: false }
          : entry.tool,
      );
  }
  subagents(auth: AgentAuthContext) {
    return (this.profile.subagents ?? [])
      .filter(({ permission }) => auth.permissions.includes(permission))
      .map(({ agent }) => agent);
  }
  evidence(name: string): ToolEvidencePolicy & {
    kind: NonNullable<ToolEvidencePolicy["kind"]>;
    riskLevel: AgentToolPolicy["riskLevel"] | null;
  } {
    const entry = this.profile.tools.find((item) => item.tool.name === name);
    if (entry) return { kind: "builtin", riskLevel: entry.riskLevel, ...entry.evidence };
    if (name === "load_skill" || name === "read_resource")
      return { kind: "skill", riskLevel: "read" };
    if (this.profile.subagents?.some(({ agent }) => agent.name === name))
      return { kind: "delegation", riskLevel: "read" };
    return { kind: "builtin", riskLevel: name === DISCOVERY_TOOL_NAME ? "read" : null };
  }
  cachedTools(auth: AgentAuthContext) {
    return this.profile.tools
      .filter(
        ({ tool, cache, riskLevel }) =>
          cache && riskLevel === "read" && this.allowed(auth, tool.name),
      )
      .map(({ tool }) => tool.name);
  }
  supportsSkillScripts(auth: AgentAuthContext) {
    return this.profile.tools.some(
      (entry) =>
        Boolean(entry.skillBinding?.enablesScripts) && Boolean(this.allowed(auth, entry.tool.name)),
    );
  }
  promptGuidance(auth: AgentAuthContext, mode: AgentExecutionMode = "chat"): string[] {
    const guidance: string[] = [];
    const seen = new Set<string>();
    for (const entry of this.profile.tools) {
      if (
        !entry.promptGuidance ||
        !supportsExecutionMode(entry, mode) ||
        !this.allowed(auth, entry.tool.name)
      )
        continue;
      const text =
        typeof entry.promptGuidance === "function"
          ? entry.promptGuidance(mode)
          : entry.promptGuidance;
      if (text && !seen.has(text)) {
        seen.add(text);
        guidance.push(text);
      }
    }
    return guidance;
  }
  guard(
    auth: AgentAuthContext,
    skills: ReadonlySet<string> = new Set(),
    violations?: Set<GuardViolation>,
    loaded: ReadonlySet<string> = new Set(),
  ): ChatMiddleware {
    const skillBindings = new Map(
      this.profile.tools
        .filter((entry) => entry.skillBinding)
        .map((entry) => [entry.tool.name, entry.skillBinding!] as const),
    );
    const skillTool = (name: string) =>
      name === "load_skill" || name === "read_resource" || skillBindings.has(name);
    const denied = new Set<string>();
    const authorizedSkills = new Set<string>();
    const agents = this.subagents(auth);
    const lazy = this.tools(auth).some((tool) => tool.lazy);
    const allowed = (name: string) => {
      if (name === DISCOVERY_TOOL_NAME) return lazy;
      if (name === "read_resource") return loaded.size > 0;
      if (skillBindings.has(name)) return loaded.size > 0 && Boolean(this.allowed(auth, name));
      if (name === "load_skill") return skills.size > 0;
      return this.allowed(auth, name) || agents.some((agent) => agent.name === name);
    };
    return {
      name: "permission-guard",
      onGuardToolCall: (_, call) => {
        if (skillTool(call.toolName)) {
          const args = call.args as Record<string, unknown> | null;
          const binding = skillBindings.get(call.toolName);
          if (binding) {
            const slug = args?.[binding.slugField];
            if (this.allowed(auth, call.toolName) && typeof slug === "string" && loaded.has(slug)) {
              authorizedSkills.add(call.toolCallId);
              return;
            }
          } else {
            const load = call.toolName === "load_skill";
            const name = load ? args?.name : args?.skill;
            if (typeof name === "string" && (load ? skills : loaded).has(name)) {
              authorizedSkills.add(call.toolCallId);
              return;
            }
          }
        } else if (allowed(call.toolName)) return;
        violations?.add(skillTool(call.toolName) ? "skill" : "permission");
        return { type: "skip", result: { error: "FORBIDDEN" } };
      },
      onAfterToolCall(_, info) {
        if (auth.automationTools && info.ok && allowed(info.toolName))
          auth.automationTools.add(info.toolName);
      },
      // The SDK rejects unknown Skill names during enum validation, before onGuardToolCall.
      onToolPhaseComplete(_, { results }) {
        if (
          results.some((call) => skillTool(call.toolName) && !authorizedSkills.has(call.toolCallId))
        )
          violations?.add("skill");
      },
      // A model can hallucinate even a pruned tool. Unknown tools never reach
      // SDK execution hooks; don't send their preliminary events to the browser.
      onChunk: (_, chunk) => {
        if (chunk.type === "TOOL_CALL_START" && !allowed(chunk.toolCallName)) {
          violations?.add(skillTool(chunk.toolCallName) ? "skill" : "permission");
          denied.add(chunk.toolCallId);
        }
        if ("toolCallId" in chunk && chunk.toolCallId && denied.has(chunk.toolCallId)) return null;
      },
    };
  }
}
