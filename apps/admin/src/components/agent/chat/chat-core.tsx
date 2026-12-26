import { Link } from "@tanstack/react-router";
import { AgentDevtools } from "@tenson/agent/ui";
import type { AgentPageContext } from "@tenson/shared";
import { ChatStream } from "@tenson/ui/ai-elements/chat";
import { SuggestionEmptyState } from "@tenson/ui/ai-elements/suggestion";
import { cn } from "@tenson/ui/lib/utils";
import { type ReactNode, Suspense, useReducer } from "react";
import { useTranslations } from "use-intl";

import { useAuthz } from "../../../lib/auth/authz";
import { AgentAttachmentComposer } from "../attachments/attachment-composer";
import { DocumentSources } from "../knowledge/document-location";
import { ModelOverrideBar } from "../models/model-override";
import { ConversationViewContext } from "./chat-binding";
import { ChatSetup } from "./chat-setup";
import { selectAgentSuggestionKeys } from "./chat-suggestions";
import { FeedbackThread } from "./feedback";
import { useChatSession } from "./use-chat-session";

export { useAgentThreadsQuery, type AgentThread } from "./use-chat-session";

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
  const {
    agentId,
    chat,
    streaming,
    busy,
    capabilities,
    modelOverride,
    setModelOverride,
    overrideProps,
    pendingId,
    submissionError,
    dictationBusy,
    setDictationBusy,
    conversation,
    retryContext,
    sendText,
    sendAttachments,
    stop,
  } = useChatSession({ threadId, pageContext, onBusyChange, recover });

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
  const ready = capabilities.data?.chatReady === true;
  const setup = <ChatSetup data={capabilities.data} failed={capabilities.isError} />;
  const showEmpty = !chat.isHydrating && chat.messages.length === 0 && !chat.hasPendingInterrupts;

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
          showEmpty && ready ? (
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
          ) : showEmpty && !ready ? (
            <div className="mx-auto flex min-h-[45cqh] max-w-md flex-col items-center justify-center gap-3 text-center">
              {setup}
            </div>
          ) : undefined
        }
      >
        <ConversationViewContext
          value={{ layout, streaming, threadId, pendingId, retry: retryContext }}
        >
          <FeedbackThread value={streaming || chat.isHydrating ? null : threadId}>
            <DocumentSources value={conversation.sources}>
              <chat.AppChat />
            </DocumentSources>
          </FeedbackThread>
        </ConversationViewContext>
      </ChatStream>
      {!showEmpty && !chat.isHydrating && setup}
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
      {(ready || streaming) && (
        <AgentAttachmentComposer
          key={JSON.stringify([userId, threadId])}
          agentId={agentId}
          modelOverride={overrideProps}
          threadId={threadId}
          contentClassName={isWorkspace ? "mx-auto w-full max-w-3xl" : undefined}
          toolbar={
            <ModelOverrideBar
              capabilities={capabilities.data}
              disabled={!ready || busy || chat.hasPendingInterrupts || chat.resuming}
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
          loading={!ready || chat.isHydrating || chat.hasPendingInterrupts || chat.resuming}
          onDictationBusyChange={setDictationBusy}
          onSend={sendText}
          onSendAttachments={sendAttachments}
          onStop={stop}
        />
      )}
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
