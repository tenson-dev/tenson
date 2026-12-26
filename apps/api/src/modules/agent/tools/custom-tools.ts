import type { AgentForm, AgentToolEntry } from "@tenson/agent/server";

import type { AgentServices } from "../chat/runtime";

export interface CustomAgentToolBundle {
  readonly tools: readonly AgentToolEntry[];
  readonly forms?: readonly AgentForm[];
}

export type CustomAgentToolProvider = (
  runtime: AgentServices,
  agentId: string,
) => CustomAgentToolBundle;

/**
 * Downstream business Agent tool and form providers.
 *
 * Place custom business tools in isolated module directories (for example
 * `apps/api/src/modules/<module>/agent-tools.ts`) and register each provider
 * here instead of editing `builtins.ts` or `../chat/runtime.ts` directly.
 *
 * Every registered tool automatically participates in:
 * - Agent Definition tool choices and RBAC permission governance (`builtinPolicies`)
 * - Chat, delegation, automation, and approval-resume runtimes (`builtinTools`)
 */
export const customToolProviders: readonly CustomAgentToolProvider[] = [];

export function loadCustomTools(
  runtime: AgentServices,
  agentId: string,
  providers: readonly CustomAgentToolProvider[] = customToolProviders,
): { tools: AgentToolEntry[]; forms: AgentForm[] } {
  const tools: AgentToolEntry[] = [];
  const forms: AgentForm[] = [];
  for (const provider of providers) {
    const bundle = provider(runtime, agentId);
    tools.push(...bundle.tools);
    if (bundle.forms?.length) forms.push(...bundle.forms);
  }
  return { tools, forms };
}
