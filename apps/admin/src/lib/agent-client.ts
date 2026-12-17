import type { RegisteredRouter } from "@tanstack/react-router";
import {
  approvalSchema,
  createAgentClient,
  defineFormInterrupt,
  toolDefinition,
} from "@workspace/agent/client";
import {
  exportCardSchema,
  userListNavigation,
  userStatusForm,
  userStatusProposal,
} from "@workspace/shared";

import { usersTableSearch } from "./users-table-search";

export function copilotClient(router: RegisteredRouter) {
  const openUsers = toolDefinition(userListNavigation).client(async (input) => {
    const filters = userListNavigation.inputSchema.parse(input);
    await router.navigate({ to: "/system/users", search: usersTableSearch.serialize(filters) });
    return { opened: true };
  });
  // Schema only: the browser can review arguments but never executes this tool.
  const updateUserStatus = toolDefinition({
    ...userStatusProposal,
    needsApproval: true,
    approvalSchema,
  }).client();
  const exportBannedUsers = toolDefinition({
    name: "exportBannedUsers",
    description: "Department audit workbook",
    resultMetadataSchema: exportCardSchema,
  });
  return {
    ...createAgentClient({ agentId: "copilot" }),
    tools: [openUsers, updateUserStatus, exportBannedUsers] as const,
    interrupts: [defineFormInterrupt(userStatusForm)] as const,
  };
}
