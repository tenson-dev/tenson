import { createContext, useContext } from "react";

// Only Workspace changes the target. The global drawer always uses Copilot.
export const AgentIdContext = createContext("copilot");
export function useAgentId() {
  return useContext(AgentIdContext);
}
