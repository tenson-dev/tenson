import type { RegisteredRouter } from "@tanstack/react-router";
import { createAgentClient, toolDefinition } from "@workspace/agent/client";
import { userListNavigation } from "@workspace/shared";

import { usersTableSearch } from "./users-table-search";

export function copilotClient(router: RegisteredRouter) {
  const openUsers = toolDefinition(userListNavigation).client(async (input) => {
    const filters = userListNavigation.inputSchema.parse(input);
    await router.navigate({ to: "/system/users", search: usersTableSearch.serialize(filters) });
    return { opened: true };
  });
  return createAgentClient({ agentId: "copilot", clientTools: [openUsers] });
}
