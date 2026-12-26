import { chatAttachmentField } from "../../modules/agent/attachments/links";
import { removeChatReferences } from "../../modules/agent/attachments/retention";
import { knowledgeReference } from "../../modules/agent/knowledge/access";
import { attachmentExample } from "../../modules/attachment-examples/definition";
import type {
  AttachmentEntityRegistration,
  AttachmentRegistry,
} from "../../modules/attachments/references";
import { syncAttachments as sync } from "../../modules/attachments/service";

// File management and domain readers must use the same record visibility rules.
export const entities: AttachmentEntityRegistration[] = [attachmentExample, knowledgeReference];
export const attachmentRegistry: AttachmentRegistry = {
  entities,
  dependents: [{ entityType: chatAttachmentField.entityType, remove: removeChatReferences }],
};
export const syncAttachments = sync.bind(null, attachmentRegistry);
