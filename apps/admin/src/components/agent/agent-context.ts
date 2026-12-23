import { createContext, useContext } from "react";

// Only Workspace changes the target. The global drawer always uses Copilot.
export const AgentIdContext = createContext("copilot");
export const AgentNameContext = createContext<string | undefined>(undefined);

export function useAgentId() {
  return useContext(AgentIdContext);
}

export function useAgentName() {
  return useContext(AgentNameContext);
}
