import { PencilEdit02Icon, RefreshCwIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { RegisteredRouter } from "@tanstack/react-router";
import type { UIMessage } from "@tenson/agent/client";
import { createChatHook, type InterruptProps } from "@tenson/agent/ui";
import { transcriptionActivityType, transcriptionProgress } from "@tenson/shared";
import { ChatMessage, MessageCopyButton, MessageText } from "@tenson/ui/ai-elements/message";
import { Reasoning } from "@tenson/ui/ai-elements/reasoning";
import { Button } from "@tenson/ui/components/button";
import { Textarea } from "@tenson/ui/components/textarea";
import { cn } from "@tenson/ui/lib/utils";
import { createContext, useContext, useState } from "react";
import { useTranslations } from "use-intl";

import { copilotClient } from "../../../lib/agent-client";
import { MessageAttachments } from "../attachments/message-attachments";
import { AutomationApproval } from "../automations/automation-tools";
import {
  aggregateMessageKnowledgeSources,
  MessageKnowledgeSourcesContext,
} from "../knowledge/document-location";
import { GenericMcpApproval, isMcpToolName } from "../mcp/mcp-tool-cards";
import { useAgentName } from "../shared/agent-context";
import type { conversationMessages } from "./conversation-messages";
import { ReplyFeedback } from "./feedback";
import { NoticeDraftApproval, ScheduledJobRunApproval } from "./job-notice-tools";
import { toolsComponents, userPreview } from "./tool-replies";
import { UserStatusApproval, UserStatusScope } from "./user-status";

export interface RetryContextValue {
  forMessage: ReturnType<typeof conversationMessages>["forMessage"];
  disabled: boolean;
  editingMessageId: string | null;
  setEditingMessageId: (id: string | null) => void;
  onRegenerate: () => void;
  onEditSubmit: (messageId: string, content: string) => void;
}

export interface ConversationViewContextValue {
  layout: "drawer" | "workspace";
  streaming: boolean;
  threadId: string;
  pendingId?: string;
  retry: RetryContextValue;
}

export const ConversationViewContext = createContext<ConversationViewContextValue | null>(null);

export function getMessageText(message: Pick<UIMessage, "parts">): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.content)
    .join("");
}

function InlineMessageEditor({
  initialText,
  disabled,
  onCancel,
  onSubmit,
}: {
  initialText: string;
  disabled: boolean;
  onCancel: () => void;
  onSubmit: (nextText: string) => void;
}) {
  const t = useTranslations("shell.copilot");
  const [draft, setDraft] = useState(initialText);
  const trimmed = draft.trim();
  const submit = () => {
    if (!disabled && trimmed) onSubmit(trimmed);
  };
  return (
    <div className="flex min-w-[min(22rem,70vw)] flex-col gap-2">
      <Textarea
        aria-label={t("editMessage")}
        placeholder={t("editPlaceholder")}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
        rows={3}
        className="min-h-18 resize-y bg-background text-sm"
      />
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button type="button" size="sm" disabled={disabled || !trimmed} onClick={submit}>
          {t("saveAndResend")}
        </Button>
      </div>
    </div>
  );
}

function ReasoningPart({ text }: { text: string }) {
  const t = useTranslations("shell.copilot");
  const view = useContext(ConversationViewContext);
  const streaming = view?.streaming ?? false;
  return (
    <Reasoning text={text} streaming={streaming} label={t(streaming ? "thinking" : "thought")} />
  );
}

export function bindChat(router: RegisteredRouter, agentId: string) {
  const options = copilotClient(router, agentId);
  const staticInterruptTools = {
    updateUserStatus: UserStatusApproval,
    triggerScheduledJobRun: ScheduledJobRunApproval,
    createMyAutomation: AutomationApproval,
    updateMyAutomationStatus: AutomationApproval,
    createNoticeDraft: (
      props: InterruptProps<ReturnType<typeof copilotClient>, "createNoticeDraft">,
    ) => <NoticeDraftApproval {...props} mode="create" />,
    updateNoticeDraft: (
      props: InterruptProps<ReturnType<typeof copilotClient>, "updateNoticeDraft">,
    ) => <NoticeDraftApproval {...props} mode="update" />,
  };

  const binding = createChatHook({
    options,
    components: {
      layout: ({ Messages, Interrupts }) => (
        <>
          <Messages />
          <Interrupts />
        </>
      ),
      message: function Message({ message, Parts }) {
        const t = useTranslations("shell.copilot");
        const agentName = useAgentName();
        const { layout, threadId, pendingId, retry } = useContext(ConversationViewContext)!;
        if (message.role === "activity") return <Parts />;
        const state = retry.forMessage(message.id);
        if (!state) return null;
        const user = message.role === "user";
        const knowledgeSources = user ? null : aggregateMessageKnowledgeSources(message.parts);
        const replyText =
          message.role === "assistant"
            ? message.parts
                .filter((part) => part.type === "text")
                .map((part) => part.content)
                .join("\n")
                .trim()
            : "";
        const { editBlocked, isLatestAssistant, regenerateBlocked } = state;
        const isEditing = user && retry.editingMessageId === message.id;
        const canShowEdit = user && message.id !== pendingId && !isEditing;
        const actions =
          replyText || isLatestAssistant || canShowEdit ? (
            <>
              {canShowEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={retry.disabled || editBlocked}
                  aria-label={t("editMessage")}
                  title={editBlocked ? t("editBlockedByApproval") : t("editMessage")}
                  onClick={() => retry.setEditingMessageId(message.id)}
                >
                  <HugeiconsIcon aria-hidden="true" icon={PencilEdit02Icon} strokeWidth={2} />
                </Button>
              )}
              {replyText && (
                <>
                  <MessageCopyButton text={replyText} />
                  <ReplyFeedback messageId={message.id} />
                </>
              )}
              {isLatestAssistant && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={retry.disabled || regenerateBlocked}
                  aria-label={t("regenerate")}
                  title={regenerateBlocked ? t("editBlockedByApproval") : t("regenerate")}
                  onClick={retry.onRegenerate}
                >
                  <HugeiconsIcon aria-hidden="true" icon={RefreshCwIcon} strokeWidth={2} />
                </Button>
              )}
            </>
          ) : undefined;
        return (
          <ChatMessage
            user={user}
            author={user ? t("you") : (agentName ?? t("title"))}
            variant={layout === "workspace" ? "workspace" : "compact"}
            continued={state.continued}
            actions={actions}
          >
            {/* The SDK inserts an optimistic message before the server binds its files. */}
            {user && message.id !== pendingId && message.metadata?.attachments != null && (
              <MessageAttachments
                threadId={threadId}
                messageId={message.id}
                attachments={message.metadata.attachments}
              />
            )}
            {isEditing ? (
              <InlineMessageEditor
                initialText={getMessageText(message)}
                disabled={retry.disabled}
                onCancel={() => retry.setEditingMessageId(null)}
                onSubmit={(content) => retry.onEditSubmit(message.id, content)}
              />
            ) : (
              <MessageKnowledgeSourcesContext value={knowledgeSources}>
                <Parts />
              </MessageKnowledgeSourcesContext>
            )}
          </ChatMessage>
        );
      },
    },
    activitiesComponents: {
      [transcriptionActivityType]: function Transcription({ part }) {
        const t = useTranslations("shell.copilot");
        const progress = transcriptionProgress.safeParse(part.content).data;
        if (!progress) return null;
        const { stage, completed, total, fileIndex, code } = progress;
        return (
          <output
            className="flex items-center gap-2 px-3 py-1 text-xs text-muted-foreground"
            aria-live="polite"
            aria-atomic="true"
          >
            <span>{t("transcription.file", { fileIndex })}</span>
            <span className={cn(stage === "failed" && "text-destructive")}>
              {t(`transcription.${code ?? stage}`, { completed, total })}
            </span>
          </output>
        );
      },
    },
    partsComponents: {
      thinking: ({ part }) => <ReasoningPart text={part.content} />,
      text: ({ part }) => <MessageText text={part.content} />,
      structuredOutput: ({ part }) => userPreview(part.data ?? part.partial),
    },
    interruptsComponents: {
      generic: { userStatusScope: UserStatusScope },
      tools: new Proxy(staticInterruptTools, {
        get(target, prop, receiver) {
          if (typeof prop === "string" && !Object.hasOwn(target, prop) && isMcpToolName(prop)) {
            return GenericMcpApproval;
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    },
    toolsComponents,
  });
  return {
    ...binding,
    submitAttachments: options.submitAttachments,
    submitMessage: options.submitMessage,
    submitRetry: options.submitRetry,
  };
}
