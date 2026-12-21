import { PencilEdit02Icon, RefreshCwIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter, type RegisteredRouter } from "@tanstack/react-router";
import { type RetryReceipt, type UIMessage } from "@tenson/agent/client";
import { AgentDevtools, createChatHook, type InterruptProps } from "@tenson/agent/ui";
import type { ApiComponents } from "@tenson/api-client";
import {
  transcriptionActivityType,
  transcriptionProgress,
  type AgentPageContext,
  type AgentSkillRef,
  attachmentSubmissionKey,
  PERMISSIONS,
} from "@tenson/shared";
import { ChatStream } from "@tenson/ui/ai-elements/chat";
import { ChatMessage, MessageCopyButton, MessageText } from "@tenson/ui/ai-elements/message";
import { Reasoning } from "@tenson/ui/ai-elements/reasoning";
import { SuggestionEmptyState } from "@tenson/ui/ai-elements/suggestion";
import { Button } from "@tenson/ui/components/button";
import { Textarea } from "@tenson/ui/components/textarea";
import { cn } from "@tenson/ui/lib/utils";
import {
  createContext,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { useTranslations } from "use-intl";

import { copilotClient } from "../../lib/agent-client";
import { $api } from "../../lib/api";
import { useAuthz, useHasPermission } from "../../lib/authz";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../lib/query-keys";
import { useAgentId } from "./agent-context";
import { AgentAttachmentComposer } from "./attachment-composer";
import { AutomationApproval } from "./automation-tools";
import { selectAgentSuggestionKeys } from "./chat-suggestions";
import { DocumentSources } from "./document-location";
import { FeedbackThread, ReplyFeedback } from "./feedback";
import { NoticeDraftApproval, ScheduledJobRunApproval } from "./job-notice-tools";
import { GenericMcpApproval, isMcpToolName } from "./mcp-tool-cards";
import { MessageAttachments } from "./message-attachments";
import {
  buildModelOverrideProps,
  DEFAULT_MODEL_OVERRIDE,
  ModelOverrideBar,
  useAgentCapabilitiesQuery,
} from "./model-override";
import { ScheduleLaunch } from "./schedule-launch";
import { useSubmissionResult } from "./submission";
import { isVisibleAssistantMessage, toolsComponents, userPreview } from "./tool-replies";
import { UserStatusApproval, UserStatusScope } from "./user-status";

export type AgentThread = ApiComponents["schemas"]["AgentThread"];

const ConversationThreadContext = createContext<{ threadId: string; pendingId?: string }>({
  threadId: "",
});
const CopilotStreamingContext = createContext(false);
const ConversationLayoutContext = createContext<"drawer" | "workspace">("drawer");

interface RetryContextValue {
  messageIndexById: ReadonlyMap<string, number>;
  continuedAssistantIds: ReadonlySet<string>;
  disabled: boolean;
  editingMessageId: string | null;
  setEditingMessageId: (id: string | null) => void;
  lastApprovalBoundaryIndex: number;
  lastUserIndex: number;
  latestAssistantMessageId: string | null;
  onRegenerate: () => void;
  onEditSubmit: (messageId: string, content: string) => void;
}

const ConversationRetryContext = createContext<RetryContextValue>({
  messageIndexById: new Map(),
  continuedAssistantIds: new Set(),
  disabled: true,
  editingMessageId: null,
  setEditingMessageId: () => {},
  lastApprovalBoundaryIndex: -1,
  lastUserIndex: -1,
  latestAssistantMessageId: null,
  onRegenerate: () => {},
  onEditSubmit: () => {},
});

function getMessageText(message: Pick<UIMessage, "parts">): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.content)
    .join("");
}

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
  const streaming = useContext(CopilotStreamingContext);
  return (
    <Reasoning text={text} streaming={streaming} label={t(streaming ? "thinking" : "thought")} />
  );
}

function bindChat(router: RegisteredRouter, agentId: string) {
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
        const layout = useContext(ConversationLayoutContext);
        const { threadId, pendingId } = useContext(ConversationThreadContext);
        const retry = useContext(ConversationRetryContext);
        const sources = useContext(DocumentSources);
        if (message.role === "activity") return <Parts />;
        const user = message.role === "user";
        if (!user && !isVisibleAssistantMessage(message, sources)) return null;
        const replyText =
          message.role === "assistant"
            ? message.parts
                .filter((part) => part.type === "text")
                .map((part) => part.content)
                .join("\n")
                .trim()
            : "";
        const messageIndex = retry.messageIndexById.get(message.id) ?? -1;
        const isEditing = user && retry.editingMessageId === message.id;
        const editBlocked =
          retry.lastApprovalBoundaryIndex !== -1 && messageIndex <= retry.lastApprovalBoundaryIndex;
        const canShowEdit = user && message.id !== pendingId && messageIndex >= 0 && !isEditing;
        const isLatestAssistant = !user && retry.latestAssistantMessageId === message.id;
        const regenerateBlocked =
          retry.lastApprovalBoundaryIndex !== -1 &&
          retry.lastUserIndex <= retry.lastApprovalBoundaryIndex;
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
            author={t(user ? "you" : "title")}
            variant={layout === "workspace" ? "workspace" : "compact"}
            continued={!user && retry.continuedAssistantIds.has(message.id)}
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
              <Parts />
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

function useAgentConversation({ threadId }: { threadId: string }) {
  const router = useRouter();
  const agentId = useAgentId();
  const queryClient = useQueryClient();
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
      if (
        chat.messages.some((message) =>
          message.parts.some(
            (p) =>
              p.type === "tool-call" &&
              (p.name === "createMyAutomation" || p.name === "updateMyAutomationStatus"),
          ),
        )
      )
        void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentAutomations);
    }
    wasStreamingRef.current = streaming;
  }, [queryClient, streaming, chat.messages]);

  return { chat, streaming, busy, submitAttachments, submitMessage, submitRetry };
}

interface ConversationProps {
  threadId: string;
  layout?: "drawer" | "workspace";
  className?: string;
  onBusyChange: (busy: boolean) => void;
  composerHeader?: ReactNode;
  pageContext?: AgentPageContext;
}

export function AgentConversationView(props: ConversationProps) {
  const [revision, recover] = useReducer((count: number) => count + 1, 0);
  // A committed POST or a local stop can leave the last activity unseen.
  // The SDK then hydrates the authoritative snapshot and rejoins the active run.
  return (
    <AgentConversationSession
      key={JSON.stringify([props.threadId, revision])}
      {...props}
      recover={recover}
    />
  );
}

function AgentConversationSession({
  threadId,
  onBusyChange,
  recover,
  layout = "drawer",
  className,
  composerHeader,
  pageContext,
}: ConversationProps & { recover: () => void }) {
  const submissionResult = useSubmissionResult();
  const { chat, streaming, busy, submitAttachments, submitMessage, submitRetry } =
    useAgentConversation({
      threadId,
    });
  const agentId = useAgentId();
  const capabilities = useAgentCapabilitiesQuery({ agentId });
  const [modelOverride, setModelOverride] = useState(DEFAULT_MODEL_OVERRIDE);
  const [pending, setPending] = useState<{ key: string; id: string } | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [submissionError, setSubmissionError] = useState<string>();
  const [dictationBusy, setDictationBusy] = useState(false);
  useLayoutEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  const t = useTranslations("shell.copilot");
  const tMcp = useTranslations("agent.mcp");
  const isWorkspace = layout === "workspace";
  const authz = useAuthz();
  const userId = authz?.userId;
  const suggestionKeys = selectAgentSuggestionKeys(
    agentId === "copilot" ? authz : null,
    pageContext?.pageKey,
  );
  const suggestions = suggestionKeys.map((key) => t(`suggestions.${key}`));
  const showEmpty = !chat.isHydrating && chat.messages.length === 0 && !chat.hasPendingInterrupts;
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
  }, [launch, threadId, chat.isHydrating, busy]);
  const retryDisabled = streaming || chat.isHydrating || chat.hasPendingInterrupts || chat.resuming;
  const messageIndexById = new Map(chat.messages.map((message, index) => [message.id, index]));
  let lastApprovalBoundaryIndex = -1;
  let lastUserIndex = -1;
  for (let index = 0; index < chat.messages.length; index += 1) {
    const message = chat.messages[index]!;
    if (isApprovalBoundaryMessage(message)) lastApprovalBoundaryIndex = index;
    if (message.role === "user") lastUserIndex = index;
  }
  const sources = {
    canRead: useHasPermission(PERMISSIONS.SYSTEM_FILE_DOWNLOAD),
    filesByMessage: new Map(
      chat.messages.flatMap((message) =>
        message.role === "user" && message.metadata?.attachments
          ? [[message.id, message.metadata.attachments] as const]
          : [],
      ),
    ),
  };
  let latestAssistantMessageId: string | null = null;
  if (lastUserIndex >= 0) {
    for (let index = chat.messages.length - 1; index > lastUserIndex; index -= 1) {
      const message = chat.messages[index]!;
      if (isVisibleAssistantMessage(message, sources)) {
        latestAssistantMessageId = message.id;
        break;
      }
    }
  }
  const continuedAssistantIds = new Set<string>();
  let previousVisibleRole: "user" | "assistant" | null = null;
  for (const message of chat.messages) {
    if (message.role === "user") {
      previousVisibleRole = "user";
    } else if (message.role === "assistant" && isVisibleAssistantMessage(message, sources)) {
      if (previousVisibleRole === "assistant") continuedAssistantIds.add(message.id);
      previousVisibleRole = "assistant";
    }
  }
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
    messageIndexById,
    continuedAssistantIds,
    disabled: retryDisabled,
    editingMessageId,
    setEditingMessageId,
    lastApprovalBoundaryIndex,
    lastUserIndex,
    latestAssistantMessageId,
    onRegenerate: () => {
      if (retryDisabled || lastUserIndex < 0) return;
      const target = chat.messages[lastUserIndex]!;
      void runRetry("regenerate", lastUserIndex, getMessageText(target));
    },
    onEditSubmit: (messageId, content) => {
      if (retryDisabled) return;
      const targetIndex = messageIndexById.get(messageId) ?? -1;
      if (targetIndex < 0) return;
      void runRetry("edit", targetIndex, content);
    },
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <ChatStream
        contentClassName={
          isWorkspace ? "mx-auto w-full max-w-3xl px-4 pt-8 pb-6 sm:px-6" : undefined
        }
        logClassName={isWorkspace ? "gap-6" : undefined}
        streaming={streaming}
        status={chat.isHydrating ? t("loading") : streaming ? t("generating") : undefined}
        error={
          submissionError ??
          (chat.error ||
          chat.interruptErrors.length ||
          chat.interrupts.some((item) => item.errors.length)
            ? t("failed")
            : undefined)
        }
        emptyState={
          showEmpty ? (
            <SuggestionEmptyState
              title={t("emptyTitle")}
              description={t("emptyDescription")}
              suggestions={suggestions}
              suggestionsDisabled={
                busy || dictationBusy || chat.hasPendingInterrupts || chat.resuming
              }
              onSelectSuggestion={(prompt) => {
                if (busy || dictationBusy || chat.hasPendingInterrupts || chat.resuming) return;
                void sendText(prompt);
              }}
              variant={isWorkspace ? "plain" : "card"}
            />
          ) : undefined
        }
      >
        <ConversationLayoutContext value={layout}>
          <CopilotStreamingContext value={streaming}>
            <FeedbackThread value={streaming || chat.isHydrating ? null : threadId}>
              <ConversationThreadContext value={{ threadId, pendingId: pending?.id }}>
                <ConversationRetryContext value={retryContext}>
                  <DocumentSources value={sources}>
                    <chat.AppChat />
                  </DocumentSources>
                </ConversationRetryContext>
              </ConversationThreadContext>
            </FeedbackThread>
          </CopilotStreamingContext>
        </ConversationLayoutContext>
      </ChatStream>
      {composerHeader}
      {capabilities.data?.mcpAuthNeeded?.length ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-3 gap-y-1 border-t bg-muted/30 px-4 py-2 text-xs text-muted-foreground",
            isWorkspace && "mx-auto w-full max-w-3xl rounded-t-xl border-x",
          )}
        >
          {capabilities.data.mcpAuthNeeded.map(({ slug, name }) => (
            <Link
              key={slug}
              to="/account"
              search={{ tab: "mcp" }}
              className="font-medium text-primary underline underline-offset-4"
            >
              {tMcp("authorizeName", { name })}
            </Link>
          ))}
        </div>
      ) : null}
      <AgentAttachmentComposer
        key={JSON.stringify([userId, threadId])}
        agentId={agentId}
        modelOverride={overrideProps}
        threadId={threadId}
        contentClassName={isWorkspace ? "mx-auto w-full max-w-3xl" : undefined}
        toolbar={
          <ModelOverrideBar
            capabilities={capabilities.data}
            disabled={busy || chat.hasPendingInterrupts || chat.resuming}
            onChange={setModelOverride}
            value={modelOverride}
          />
        }
        labels={{
          message: t("message"),
          send: t("send"),
          stop: t("stop"),
          placeholder: t("placeholder"),
          hint: t("hint"),
        }}
        layout={layout}
        streaming={streaming}
        loading={chat.isHydrating || chat.hasPendingInterrupts || chat.resuming}
        onDictationBusyChange={setDictationBusy}
        onSend={sendText}
        onSendAttachments={async (content, files, options) => {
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
        }}
        onStop={() => {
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
        }}
      />
      {import.meta.env.DEV &&
        AgentDevtools &&
        typeof location !== "undefined" &&
        new URLSearchParams(location.search).has("ai-devtools") && (
          <Suspense fallback={null}>
            <AgentDevtools />
          </Suspense>
        )}
    </div>
  );
}
