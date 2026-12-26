import type { UIMessage } from "@tenson/agent/client";

import { isVisibleAssistantMessage } from "./tool-replies";

function isApprovalBoundaryMessage(message: UIMessage): boolean {
  if (message.metadata?.approvalBoundary === true) return true;
  if (message.role !== "assistant") return false;
  return message.parts.some(
    (part) =>
      part.type === "tool-call" &&
      (part.state === "approval-requested" ||
        (part.approval?.needsApproval === true && part.approval.approved !== false)),
  );
}

export function conversationMessages(messages: readonly UIMessage[], canRead: boolean) {
  const sources = {
    canRead,
    filesByMessage: new Map(
      messages.flatMap((message) =>
        message.role === "user" && message.metadata?.attachments
          ? [[message.id, message.metadata.attachments] as const]
          : [],
      ),
    ),
  };
  // An invisible approval still locks earlier turns. Only visible replies
  // participate in grouping and determine where the regenerate action appears.
  const boundary = messages.findLastIndex(isApprovalBoundaryMessage);
  const visible = new Map<string, { continued: boolean; index: number }>();
  let lastUser = -1;
  let lastReply: string | undefined;
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") {
      lastUser = index;
      lastReply = undefined;
      visible.set(message.id, { index, continued: false });
    } else if (isVisibleAssistantMessage(message, sources)) {
      visible.set(message.id, { index, continued: lastReply !== undefined });
      lastReply = message.id;
    }
  }

  return {
    sources,
    forMessage: (id: string) => {
      const entry = visible.get(id);
      if (!entry) return;
      return {
        continued: entry.continued,
        editBlocked: entry.index <= boundary,
        isLatestAssistant: lastUser >= 0 && id === lastReply,
        regenerateBlocked: lastUser <= boundary,
      };
    },
    editTarget(id: string) {
      const index = visible.get(id)?.index;
      if (index !== undefined && index > boundary && messages[index]?.role === "user") return index;
    },
    regenerateTarget() {
      if (lastReply !== undefined && lastUser > boundary) return lastUser;
    },
  };
}
