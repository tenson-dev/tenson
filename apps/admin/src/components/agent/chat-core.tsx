import { UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, type RegisteredRouter } from "@tanstack/react-router";
import { parsePartialJSON } from "@tenson/agent/client";
import {
  AgentDevtools,
  createChatHook,
  type InterruptProps,
  type ToolProps,
} from "@tenson/agent/ui";
import type { ApiComponents } from "@tenson/api-client";
import {
  transcriptionActivityType,
  transcriptionProgress,
  type AgentPageContext,
  attachmentLocationSchema,
  exportCardSchema,
  userListNavigation,
} from "@tenson/shared";
import {
  AgentCopyButton,
  AgentEmptyState,
  AgentMessage,
  AgentReasoning,
  AgentStream,
  AgentStreamText,
} from "@tenson/ui/blocks/agent-stream-parts";
import { Badge } from "@tenson/ui/components/badge";
import { cn } from "@tenson/ui/lib/utils";
import {
  createContext,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { useTranslations } from "use-intl";

import { copilotClient } from "../../lib/agent-client";
import { $api } from "../../lib/api";
import { useAuthz } from "../../lib/authz";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../lib/query-keys";
import { AgentAttachmentComposer } from "./attachment-composer";
import { DocumentLocation, DocumentSources } from "./document-location";
import { ExportCard } from "./export-card";
import { FeedbackThread, ReplyFeedback } from "./feedback";
import {
  NoticeDraftApproval,
  NoticeDraftResult,
  ScheduledJobRunApproval,
  ScheduledJobRunResult,
} from "./job-notice-tools";
import { GenericMcpApproval, GenericMcpToolTrace, isMcpToolName } from "./mcp-tool-cards";
import { MessageAttachments } from "./message-attachments";
import { isSystemReadonlyToolName, SystemToolTrace } from "./system-tool-cards";
import { UserStatusApproval, UserStatusResult, UserStatusScope } from "./user-status";

export type AgentThread = ApiComponents["schemas"]["AgentThread"];

export const COPILOT_AGENT_ID = "copilot" as const;

const ConversationThreadContext = createContext<{ threadId: string; pendingId?: string }>({
  threadId: "",
});
const CopilotStreamingContext = createContext(false);
const ConversationLayoutContext = createContext<"drawer" | "workspace">("drawer");
const preview = userListNavigation.inputSchema.partial();

function UserPreview({ value }: { value: unknown }) {
  const t = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const data = preview.safeParse(value).data;
  if (!data) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-muted/30 px-3 py-2.5 text-sm">
      <HugeiconsIcon
        icon={UserIcon}
        strokeWidth={2}
        className="size-4 text-muted-foreground"
        aria-hidden="true"
      />
      <strong className="font-medium">{t("preview")}</strong>
      {data.deptId && (
        <Badge variant="secondary">{t("department", { id: String(data.deptId) })}</Badge>
      )}
      {data.status && (
        <Badge variant="outline">
          {common(data.status === "disabled" ? "disabled" : "enabled")}
        </Badge>
      )}
    </div>
  );
}

function ReasoningPart({ text }: { text: string }) {
  const t = useTranslations("shell.copilot");
  const streaming = useContext(CopilotStreamingContext);
  return (
    <AgentReasoning
      text={text}
      streaming={streaming}
      label={t(streaming ? "thinking" : "thought")}
    />
  );
}

function bindChat(router: RegisteredRouter) {
  const options = copilotClient(router);
  const staticToolComponents = {
    listAttachments: DocumentLocation,
    readAttachment: DocumentLocation,
    exportBannedUsers: ({ part }: { part: { resultMetadata?: unknown } }) => {
      const card = exportCardSchema.safeParse(part.resultMetadata);
      return card.success ? <ExportCard {...card.data} /> : null;
    },
    updateUserStatus: UserStatusResult,
    triggerScheduledJobRun: ScheduledJobRunResult,
    createNoticeDraft: (
      props: ToolProps<ReturnType<typeof copilotClient>, "createNoticeDraft">,
    ) => <NoticeDraftResult result={props.result} mode="create" />,
    updateNoticeDraft: (
      props: ToolProps<ReturnType<typeof copilotClient>, "updateNoticeDraft">,
    ) => <NoticeDraftResult result={props.result} mode="update" />,
    openUsers: ({ part }: { part: { input?: unknown; arguments: string } }) => (
      <UserPreview value={part.input ?? parsePartialJSON(part.arguments)} />
    ),
  };
  const staticInterruptTools = {
    updateUserStatus: UserStatusApproval,
    triggerScheduledJobRun: ScheduledJobRunApproval,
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
        if (message.role === "activity") return <Parts />;
        const user = message.role === "user";
        if (!user) {
          const toolResults = new Map(
            message.parts
              .filter((part) => part.type === "tool-result")
              .map((part) => [part.toolCallId, part]),
          );
          const hasVisiblePart = message.parts.some((part) => {
            if (part.type === "text" || part.type === "thinking") {
              return part.content.trim().length > 0;
            }
            if (part.type === "structured-output") {
              return preview.safeParse(part.data ?? part.partial).success;
            }
            if (part.type === "tool-call") {
              if (part.name === "listAttachments" || part.name === "readAttachment") {
                return attachmentLocationSchema.safeParse(part.resultMetadata).success;
              }
              if (part.name === "exportBannedUsers") {
                return exportCardSchema.safeParse(part.resultMetadata).success;
              }
              if (part.name === "openUsers") {
                return preview.safeParse(part.input ?? parsePartialJSON(part.arguments)).success;
              }
              if (
                part.name === "updateUserStatus" ||
                part.name === "triggerScheduledJobRun" ||
                part.name === "createNoticeDraft" ||
                part.name === "updateNoticeDraft"
              ) {
                const result = toolResults.get(part.id);
                return Boolean(result && result.state !== "streaming");
              }
              return (
                isMcpToolName((part as { name: string }).name) ||
                isSystemReadonlyToolName((part as { name: string }).name)
              );
            }
            return false;
          });
          if (!hasVisiblePart) return null;
        }
        const replyText =
          message.role === "assistant"
            ? message.parts
                .filter((part) => part.type === "text")
                .map((part) => part.content)
                .join("\n")
                .trim()
            : "";
        return (
          <AgentMessage
            user={user}
            author={t(user ? "you" : "title")}
            variant={layout === "workspace" ? "workspace" : "compact"}
            actions={
              replyText ? (
                <>
                  <AgentCopyButton text={replyText} />
                  <ReplyFeedback messageId={message.id} />
                </>
              ) : undefined
            }
          >
            {/* The SDK inserts an optimistic message before the server binds its files. */}
            {user && message.id !== pendingId && message.metadata?.attachments != null && (
              <MessageAttachments
                threadId={threadId}
                messageId={message.id}
                attachments={message.metadata.attachments}
              />
            )}
            <Parts />
          </AgentMessage>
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
      text: ({ part }) => <AgentStreamText text={part.content} />,
      structuredOutput: ({ part }) => <UserPreview value={part.data ?? part.partial} />,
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
    toolsComponents: new Proxy(staticToolComponents, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && !Object.hasOwn(target, prop)) {
          if (isMcpToolName(prop)) return GenericMcpToolTrace;
          if (isSystemReadonlyToolName(prop)) return SystemToolTrace;
        }
        return Reflect.get(target, prop, receiver);
      },
    }),
  });
  return { ...binding, submitAttachments: options.submitAttachments };
}

export function useAgentThreadsQuery(options?: { enabled?: boolean }) {
  return $api.useQuery(
    "get",
    "/api/agents/{agentId}/threads",
    { params: { path: { agentId: COPILOT_AGENT_ID } } },
    {
      enabled: options?.enabled ?? true,
      refetchOnWindowFocus: false,
    },
  );
}

function useAgentConversation({ threadId }: { threadId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [{ useAppChat, submitAttachments }] = useState(() => bindChat(router));
  const chat = useAppChat({ threadId });
  const streaming = chat.isLoading || chat.sessionGenerating;
  const busy = streaming || chat.isHydrating;

  const wasStreamingRef = useRef(false);
  useEffect(() => {
    if (wasStreamingRef.current && !streaming) {
      void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentThreads);
    }
    wasStreamingRef.current = streaming;
  }, [queryClient, streaming]);

  return { chat, streaming, busy, submitAttachments };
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
  const { chat, streaming, busy, submitAttachments } = useAgentConversation({ threadId });
  const [pending, setPending] = useState<{ key: string; id: string } | null>(null);
  useLayoutEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  const t = useTranslations("shell.copilot");
  const isWorkspace = layout === "workspace";
  const userId = useAuthz()?.userId;
  const showEmpty = !chat.isHydrating && chat.messages.length === 0 && !chat.hasPendingInterrupts;

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <AgentStream
        contentClassName={
          isWorkspace ? "mx-auto w-full max-w-3xl px-4 pt-8 pb-6 sm:px-6" : undefined
        }
        logClassName={isWorkspace ? "gap-6" : undefined}
        streaming={streaming}
        status={chat.isHydrating ? t("loading") : streaming ? t("generating") : undefined}
        error={
          chat.error ||
          chat.interruptErrors.length ||
          chat.interrupts.some((item) => item.errors.length)
            ? t("failed")
            : undefined
        }
        emptyState={
          showEmpty ? (
            <AgentEmptyState
              title={t("emptyTitle")}
              description={t("emptyDescription")}
              variant={isWorkspace ? "plain" : "card"}
            />
          ) : undefined
        }
      >
        <ConversationLayoutContext value={layout}>
          <CopilotStreamingContext value={streaming}>
            <FeedbackThread value={streaming || chat.isHydrating ? null : threadId}>
              <ConversationThreadContext value={{ threadId, pendingId: pending?.id }}>
                <DocumentSources
                  value={
                    new Map(
                      chat.messages.flatMap((message) =>
                        message.role === "user" && message.metadata?.attachments
                          ? [[message.id, message.metadata.attachments] as const]
                          : [],
                      ),
                    )
                  }
                >
                  <chat.AppChat />
                </DocumentSources>
              </ConversationThreadContext>
            </FeedbackThread>
          </CopilotStreamingContext>
        </ConversationLayoutContext>
      </AgentStream>
      {composerHeader}
      <AgentAttachmentComposer
        key={JSON.stringify([userId, threadId])}
        agentId={COPILOT_AGENT_ID}
        threadId={threadId}
        contentClassName={isWorkspace ? "mx-auto w-full max-w-3xl" : undefined}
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
        onSend={(text) =>
          void chat.sendMessage(text, pageContext ? { body: { pageContext } } : undefined)
        }
        onSendAttachments={async (content, files) => {
          const attachmentIds = files.map(({ fileId }) => fileId);
          const key = JSON.stringify([content, attachmentIds]);
          const id = pending?.key === key ? pending.id : crypto.randomUUID();
          setPending({ key, id });
          const receipt = await submitAttachments(threadId, id, () =>
            chat.sendMessage(
              { id, content, metadata: { attachments: files } },
              { body: pageContext ? { attachmentIds, pageContext } : { attachmentIds } },
            ),
          );
          if (receipt.accepted) {
            setPending(null);
            if (receipt.reconstruct) recover();
          } else {
            // A pre-commit refusal must remove only the SDK's optimistic message.
            chat.setMessages(chat.messages);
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
