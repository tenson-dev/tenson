import { supportsExecutionMode, type AgentToolEntry } from "@tenson/agent/server";
import type { AgentAutomationInput } from "@tenson/shared";

import { DomainError } from "../../../lib/errors";
import { canRunAutomation } from "../automations/access";
import type { AgentServices } from "../chat/runtime";
import { resolveAgent } from "../definitions/access";
import { agentPrincipal } from "./principal";

export type AutomationToolPolicy = Pick<AgentAutomationInput, "accessLevel"> & {
  grantedTools?: readonly string[];
  approvalTimeoutMinutes?: number;
  onAccessLost?: () => void;
};

/**
 * Filters and wraps tool entries according to the active automation policy.
 *
 * - Excludes tools that do not declare `"automation"` support or exceed `read_only`.
 * - Disables result caching and derives `automatic` approval from access level / grants.
 * - Re-verifies the live Authorization Snapshot, Agent Definition visibility, and
 *   Permission set immediately before executing each tool.
 */
export function applyAutomationToolPolicy(
  runtime: Pick<AgentServices, "db" | "authzService">,
  entries: readonly AgentToolEntry[],
  {
    slug,
    builtinToolNames,
    policy,
  }: {
    slug: string;
    builtinToolNames: ReadonlySet<string>;
    policy?: AutomationToolPolicy;
  },
): AgentToolEntry[] {
  if (!policy) return [...entries];
  const readOnly = policy.accessLevel === "read_only";
  return entries.flatMap((entry) => {
    const { tool, riskLevel } = entry;
    const execute = tool.execute;
    if (
      !execute ||
      !supportsExecutionMode(entry, "automation") ||
      (readOnly && riskLevel !== "read")
    )
      return [];
    const automatic =
      (riskLevel === "write" && policy.accessLevel === "auto_write") ||
      policy.grantedTools?.includes(tool.name);
    return [
      {
        ...entry,
        automatic,
        cache: false,
        tool: {
          ...tool,
          async execute(input, options) {
            // A model turn can outlive a Role or Department change, including after an approval.
            const current = await runtime.db.transaction((tx) =>
              agentPrincipal(tx, runtime, options.context),
            );
            const agent =
              current &&
              (await resolveAgent(runtime.db, current, slug).catch((error) => {
                if (error instanceof DomainError && error.status === 404) policy.onAccessLost?.();
                throw error;
              }));
            if (
              !agent ||
              !current ||
              !canRunAutomation(current) ||
              ![entry.permission, ...(entry.additionalPermissions ?? [])].every((code) =>
                current.permissions.includes(code),
              ) ||
              (builtinToolNames.has(tool.name) && !agent.tools.includes(tool.name))
            ) {
              policy.onAccessLost?.();
              throw new Error("FORBIDDEN");
            }
            return execute(input, { ...options, context: { ...options.context, ...current } });
          },
        },
      },
    ];
  });
}
