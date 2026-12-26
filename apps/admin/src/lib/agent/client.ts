import type { RegisteredRouter } from "@tanstack/react-router";
import {
  approvalSchema,
  createAgentClient,
  defineFormInterrupt,
  toolDefinition,
} from "@tenson/agent/client";
import {
  attachmentLocationSchema,
  knowledgeSourcesSchema,
  createNoticeDraftProposal,
  createMyAutomationProposal,
  updateMyAutomationStatusProposal,
  automationToolResultMetadataSchema,
  exportCardSchema,
  noticeDraftResultMetadataSchema,
  scheduledJobRunProposal,
  scheduledJobRunResultMetadataSchema,
  updateNoticeDraftProposal,
  userListNavigation,
  userStatusForm,
  userStatusProposal,
} from "@tenson/shared";

import { usersTableSearch } from "../users/table-search";

export function copilotClient(router: RegisteredRouter, agentId: string) {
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
  const triggerScheduledJobRun = toolDefinition({
    ...scheduledJobRunProposal,
    needsApproval: true,
    approvalSchema,
    resultMetadataSchema: scheduledJobRunResultMetadataSchema,
  }).client();
  const createNoticeDraft = toolDefinition({
    ...createNoticeDraftProposal,
    needsApproval: true,
    approvalSchema,
    resultMetadataSchema: noticeDraftResultMetadataSchema,
  }).client();
  const updateNoticeDraft = toolDefinition({
    ...updateNoticeDraftProposal,
    needsApproval: true,
    approvalSchema,
    resultMetadataSchema: noticeDraftResultMetadataSchema,
  }).client();
  const exportBannedUsers = toolDefinition({
    name: "exportBannedUsers",
    description: "Department audit workbook",
    resultMetadataSchema: exportCardSchema,
  });
  const searchKnowledgeBase = toolDefinition({
    name: "searchKnowledgeBase",
    description: "Search authorized knowledge bases",
    resultMetadataSchema: knowledgeSourcesSchema,
  });
  const readAttachment = toolDefinition({
    name: "readAttachment",
    description: "Read submitted material",
    resultMetadataSchema: attachmentLocationSchema,
  });
  const listAttachments = toolDefinition({
    name: "listAttachments",
    description: "List submitted materials",
    resultMetadataSchema: attachmentLocationSchema,
  });
  return {
    ...createAgentClient({ agentId }),
    tools: [
      openUsers,
      updateUserStatus,
      triggerScheduledJobRun,
      createNoticeDraft,
      toolDefinition({
        ...createMyAutomationProposal,
        needsApproval: true,
        approvalSchema,
        resultMetadataSchema: automationToolResultMetadataSchema,
      }).client(),
      toolDefinition({
        ...updateMyAutomationStatusProposal,
        needsApproval: true,
        approvalSchema,
        resultMetadataSchema: automationToolResultMetadataSchema,
      }).client(),
      updateNoticeDraft,
      exportBannedUsers,
      listAttachments,
      readAttachment,
      searchKnowledgeBase,
    ] as const,
    interrupts: [defineFormInterrupt(userStatusForm)] as const,
  };
}
