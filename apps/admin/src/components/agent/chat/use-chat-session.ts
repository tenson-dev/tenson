import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { RetryReceipt } from "@tenson/agent/client";
import type { ApiComponents } from "@tenson/api-client";
import {
  attachmentSubmissionKey,
  PERMISSIONS,
  transcriptionActivityType,
  transcriptionProgress,
  type AgentPageContext,
  type AgentSkillRef,
  type MessageAttachment,
} from "@tenson/shared";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { ScheduleLaunch } from "../automations/schedule-launch";
import {
  buildModelOverrideProps,
  DEFAULT_MODEL_OVERRIDE,
  useAgentCapabilitiesQuery,
} from "../models/model-override";
import { useAgentId } from "../shared/agent-context";
import { bindChat, getMessageText, type RetryContextValue } from "./chat-binding";
import { conversationMessages } from "./conversation-messages";
import { useSubmissionResult } from "./submission";

export type AgentThread = ApiComponents["schemas"]["AgentThread"];

const TOOL_INVALIDATION_SCOPES = [
  {
    tools: ["createMyAutomation", "updateMyAutomationStatus"],
    scope: INVALIDATE_SCOPES.agentAutomations,
  },
] as const;

export function useAgentThreadsQuery(options?: {
  enabled?: boolean;
  keyword?: string;
  archived?: "active" | "archived" | "all";
}) {
  const agentId = useAgentId();
  const trimmedKeyword = options?.keyword?.trim();
  const archived = options?.archived ?? "active";
  return $api.useQuery(
    "get",
    "/api/agents/{agentId}/threads",
    {
      params: {
        path: { agentId },
        query: {
          archived,
          ...(trimmedKeyword ? { keyword: trimmedKeyword } : {}),
        },
      },
    },
    {
      enabled: options?.enabled ?? true,
      refetchOnWindowFocus: false,
    },
  );
}

export function useChatSession({
  threadId,
  pageContext,
  onBusyChange,
  recover,
}: {
  threadId: string;
  pageContext?: AgentPageContext;
  onBusyChange: (busy: boolean) => void;
  recover: () => void;
}) {
  const router = useRouter();
  const agentId = useAgentId();
  const queryClient = useQueryClient();
  const submissionResult = useSubmissionResult();
  const [{ useAppChat, submitAttachments, submitMessage, submitRetry }] = useState(() =>
    bindChat(router, agentId),
  );
  const chat = useAppChat({ threadId });
  const streaming = chat.isLoading || chat.sessionGenerating;
  const busy = streaming || chat.isHydrating;

  const wasStreamingRef = useRef(false);
  useEffect(() => {
    if (wasStreamingRef.current && !streaming) {
      void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentThreads);
      void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentApprovals);
      const invoked = new Set(
        chat.messages.flatMap((message) =>
          message.parts.flatMap((part) => (part.type === "tool-call" ? [part.name] : [])),
        ),
      );
      for (const { tools, scope } of TOOL_INVALIDATION_SCOPES) {
        if (tools.some((name) => invoked.has(name))) {
          void invalidateQueryScope(queryClient, scope);
        }
      }
    }
    wasStreamingRef.current = streaming;
  }, [queryClient, streaming, chat.messages]);

  const capabilities = useAgentCapabilitiesQuery({ agentId });
  const [modelOverride, setModelOverride] = useState(DEFAULT_MODEL_OVERRIDE);
  const [pending, setPending] = useState<{ key: string; id: string } | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [submissionError, setSubmissionError] = useState<string>();
  const [dictationBusy, setDictationBusy] = useState(false);

  useLayoutEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);

  const overrideProps = buildModelOverrideProps(modelOverride, capabilities.data);
  const composeBody = (options?: { attachmentIds?: number[]; skillName?: AgentSkillRef }) => {
    const body = {
      ...(options?.attachmentIds ? { attachmentIds: options.attachmentIds } : {}),
      ...(pageContext ? { pageContext } : {}),
      ...(options?.skillName ? { skillName: options.skillName } : {}),
      ...overrideProps,
    };
    return Object.keys(body).length > 0 ? body : undefined;
  };

  async function submitTurn(send: () => Promise<RetryReceipt>) {
    setSubmissionError(undefined);
    // Capture the turn before the SDK appends a message or a retry truncates history.
    const previous = chat.messages;
    const receipt = await send();
    if (!receipt.accepted) chat.setMessages(previous);
    return receipt;
  }

  async function sendText(text: string, options?: { skillName?: AgentSkillRef }) {
    if (!capabilities.data?.chatReady) return { accepted: false, clearSkill: false };
    const id = crypto.randomUUID();
    const body = composeBody(options);
    const receipt = await submitTurn(() =>
      submitMessage(id, () => chat.sendMessage({ id, content: text }, body ? { body } : undefined)),
    );
    const result = submissionResult(receipt, "message");
    setSubmissionError(result.error);
    return result;
  }

  const launch = useContext(ScheduleLaunch);
  const sent = useRef<string | null>(null);
  const sendSchedule = useEffectEvent(
    (text: string) => void sendText(text, { skillName: "schedule" }),
  );
  // A fresh drawer may hydrate after the dialog unmounts. Consume the request once even under StrictMode.
  useEffect(() => {
    const request = launch?.request;
    if (
      !capabilities.data?.chatReady ||
      !request ||
      request.threadId !== threadId ||
      sent.current === threadId ||
      chat.isHydrating ||
      busy
    )
      return;
    sent.current = threadId;
    launch.consumed();
    sendSchedule(request.text);
  }, [launch, threadId, chat.isHydrating, busy, capabilities.data?.chatReady]);

  const retryDisabled =
    !capabilities.data?.chatReady ||
    streaming ||
    chat.isHydrating ||
    chat.hasPendingInterrupts ||
    chat.resuming;
  const conversation = conversationMessages(
    chat.messages,
    useHasPermission(PERMISSIONS.SYSTEM_FILE_DOWNLOAD),
  );

  async function runRetry(action: "regenerate" | "edit", targetIndex: number, content: string) {
    const prevMessages = chat.messages;
    const targetUserMessage = prevMessages[targetIndex];
    if (!targetUserMessage || targetUserMessage.role !== "user") return;
    setEditingMessageId(null);
    const receipt = await submitTurn(() => {
      chat.setMessages(prevMessages.slice(0, targetIndex));
      return submitRetry(targetUserMessage.id, () =>
        chat.sendMessage(
          {
            id: targetUserMessage.id,
            content,
            ...(targetUserMessage.metadata ? { metadata: targetUserMessage.metadata } : {}),
          },
          {
            body: {
              action,
              targetMessageId: targetUserMessage.id,
              ...(pageContext ? { pageContext } : {}),
              ...overrideProps,
            },
          },
        ),
      );
    });
    setSubmissionError(submissionResult(receipt, "retry").error);
  }

  const retryContext: RetryContextValue = {
    forMessage: conversation.forMessage,
    disabled: retryDisabled,
    editingMessageId,
    setEditingMessageId,
    onRegenerate: () => {
      const index = conversation.regenerateTarget();
      if (retryDisabled || index === undefined) return;
      void runRetry("regenerate", index, getMessageText(chat.messages[index]!));
    },
    onEditSubmit: (messageId, content) => {
      const targetIndex = conversation.editTarget(messageId);
      if (retryDisabled || targetIndex === undefined) return;
      void runRetry("edit", targetIndex, content);
    },
  };

  async function sendAttachments(
    content: string,
    files: MessageAttachment[],
    options?: { skillName?: AgentSkillRef },
  ) {
    if (!capabilities.data?.chatReady) return { accepted: false as const };
    const attachmentIds = files.map(({ fileId }) => fileId);
    const key = attachmentSubmissionKey(content, attachmentIds, {
      ...overrideProps,
      skillName: options?.skillName,
    });
    const id = pending?.key === key ? pending.id : crypto.randomUUID();
    setPending({ key, id });
    const receipt = await submitTurn(() =>
      submitAttachments(threadId, id, () =>
        chat.sendMessage(
          { id, content, metadata: { attachments: files } },
          { body: composeBody({ attachmentIds, skillName: options?.skillName }) },
        ),
      ),
    );
    if (receipt.accepted) {
      setPending(null);
      if (receipt.reconstruct) recover();
    }
    return receipt;
  }

  function stop() {
    const awaitingTranscript = chat.messages.some(
      (message) =>
        message.role === "activity" &&
        message.parts.some((part) => {
          if (part.type !== "activity" || part.activityType !== transcriptionActivityType)
            return false;
          const stage = transcriptionProgress.safeParse(part.content).data?.stage;
          return stage === "queued" || stage === "running";
        }),
    );
    // stop() closes the local reader before the server can publish the final snapshot.
    chat.stop();
    if (awaitingTranscript) recover();
  }

  return {
    agentId,
    chat,
    streaming,
    busy,
    capabilities,
    modelOverride,
    setModelOverride,
    overrideProps,
    pendingId: pending?.id,
    submissionError,
    dictationBusy,
    setDictationBusy,
    conversation,
    retryContext,
    sendText,
    sendAttachments,
    stop,
  };
}
