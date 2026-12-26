import { FILE_BIZ_TYPES } from "@tenson/shared";

import { agentDraftPolicy } from "../../modules/agent/attachments/draft";
import { attachmentResources } from "../../modules/agent/attachments/resources";
import type { StorageExtensions } from "../../modules/storage/extensions";
import { attachmentRegistry } from "./attachments";

// Storage must account for existing objects even when no chat model is configured.
export const storageExtensions: StorageExtensions = {
  references: attachmentRegistry,
  drafts: { [FILE_BIZ_TYPES.AGENT_ATTACHMENT]: agentDraftPolicy },
  resources: [attachmentResources],
};
