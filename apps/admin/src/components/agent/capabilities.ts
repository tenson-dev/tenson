import type { ApiComponents } from "@tenson/api-client";

import { $api } from "../../lib/api";

export type AgentCapabilities = ApiComponents["schemas"]["AgentCapabilities"];

export function useAgentCapabilitiesQuery(options?: {
  agentId?: "copilot";
  enabled?: boolean;
  staleTime?: number;
  gcTime?: number;
}) {
  const agentId = options?.agentId ?? "copilot";
  return $api.useQuery(
    "get",
    "/api/agents/{agentId}/capabilities",
    { params: { path: { agentId } } },
    {
      enabled: options?.enabled ?? true,
      refetchOnWindowFocus: false,
      ...(options?.staleTime !== undefined ? { staleTime: options.staleTime } : {}),
      ...(options?.gcTime !== undefined ? { gcTime: options.gcTime } : {}),
    },
  );
}
