import { PlusSignIcon, UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter, type RegisteredRouter } from "@tanstack/react-router";
import { parsePartialJSON } from "@workspace/agent/client";
import { AgentDevtools, createChatHook } from "@workspace/agent/ui";
import type { ApiComponents } from "@workspace/api-client";
import { exportCardSchema, userListNavigation } from "@workspace/shared";
import { AgentComposer, AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import {
  AgentCopyButton,
  AgentEmptyState,
  AgentMessage,
  AgentReasoning,
  AgentStream,
  AgentStreamText,
} from "@workspace/ui/blocks/agent-stream-parts";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { createContext, Suspense, useContext, useState } from "react";
import { useTranslations } from "use-intl";

import { copilotClient } from "../../lib/agent-client";
import { $api } from "../../lib/api";
import { QueryErrorAlert } from "../query-error-alert";
import { ExportCard } from "./export-card";
import { FeedbackThread, ReplyFeedback } from "./feedback";
import { UserStatusApproval, UserStatusResult, UserStatusScope } from "./user-status";

type AgentThread = ApiComponents["schemas"]["AgentThread"];

const CopilotStreamingContext = createContext(false);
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
  return createChatHook({
    options: copilotClient(router),
    components: {
      layout: ({ Messages, Interrupts }) => (
        <>
          <Messages />
          <Interrupts />
        </>
      ),
      message: function Message({ message, Parts }) {
        const t = useTranslations("shell.copilot");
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
              if (part.name === "exportBannedUsers") {
                return exportCardSchema.safeParse(part.resultMetadata).success;
              }
              if (part.name === "openUsers") {
                return preview.safeParse(part.input ?? parsePartialJSON(part.arguments)).success;
              }
              if (part.name === "updateUserStatus") {
                const result = toolResults.get(part.id);
                return Boolean(result && result.state !== "streaming");
              }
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
            actions={
              replyText ? (
                <>
                  <AgentCopyButton text={replyText} />
                  <ReplyFeedback messageId={message.id} />
                </>
              ) : undefined
            }
          >
            <Parts />
          </AgentMessage>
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
      tools: { updateUserStatus: UserStatusApproval },
    },
    toolsComponents: {
      exportBannedUsers: ({ part }) => {
        const card = exportCardSchema.safeParse(part.resultMetadata);
        return card.success ? <ExportCard {...card.data} /> : null;
      },
      updateUserStatus: UserStatusResult,
      openUsers: ({ part }) => (
        <UserPreview value={part.input ?? parsePartialJSON(part.arguments)} />
      ),
    },
  });
}

function Conversation({ threads }: { threads: AgentThread[] }) {
  const t = useTranslations("shell.copilot");
  const router = useRouter();
  const [{ useAppChat }] = useState(() => bindChat(router));
  const [threadId, setThreadId] = useState(() => threads[0]?.id ?? crypto.randomUUID());
  const chat = useAppChat({ threadId });
  const streaming = chat.isLoading || chat.sessionGenerating;
  const threadItems = threads.map((item) => ({
    value: item.id,
    label: item.title || t("untitled"),
  }));
  const showEmpty = !chat.isHydrating && chat.messages.length === 0 && !chat.hasPendingInterrupts;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-6 py-2.5">
        {threadItems.length > 0 ? (
          <Select
            items={threadItems}
            value={threadItems.some((item) => item.value === threadId) ? threadId : null}
            onValueChange={(next) => {
              if (next) setThreadId(next);
            }}
            disabled={streaming || chat.isHydrating}
          >
            <SelectTrigger aria-label={t("threads")} size="sm" className="max-w-60 min-w-0 flex-1">
              <SelectValue placeholder={t("newChat")} />
            </SelectTrigger>
            <SelectContent>
              {threadItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span />
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={streaming || chat.isHydrating}
          onClick={() => setThreadId(crypto.randomUUID())}
        >
          <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} aria-hidden="true" />
          {t("newChat")}
        </Button>
      </div>
      <AgentStream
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
            <AgentEmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
          ) : undefined
        }
      >
        <CopilotStreamingContext value={streaming}>
          <FeedbackThread value={streaming || chat.isHydrating ? null : threadId}>
            <chat.AppChat />
          </FeedbackThread>
        </CopilotStreamingContext>
      </AgentStream>
      <AgentComposer
        labels={{
          message: t("message"),
          send: t("send"),
          stop: t("stop"),
          placeholder: t("placeholder"),
          hint: t("hint"),
        }}
        streaming={streaming}
        loading={chat.isHydrating || chat.hasPendingInterrupts || chat.resuming}
        onSend={(text) => void chat.sendMessage(text)}
        onStop={chat.stop}
      />
      {import.meta.env.DEV &&
        AgentDevtools &&
        typeof location !== "undefined" &&
        new URLSearchParams(location.search).has("ai-devtools") && (
          <Suspense fallback={null}>
            <AgentDevtools />
          </Suspense>
        )}
    </>
  );
}

export default function Copilot({ onClose }: { onClose: () => void }) {
  const t = useTranslations("shell.copilot");
  const threads = $api.useQuery(
    "get",
    "/api/agents/{agentId}/threads",
    { params: { path: { agentId: "copilot" } } },
    { gcTime: 0, refetchOnWindowFocus: false },
  );
  return (
    <AgentCopilot title={t("title")} description={t("description")} onClose={onClose}>
      {threads.isPending ? (
        <output className="p-6">{t("loading")}</output>
      ) : threads.isError ? (
        <div className="p-6">
          <QueryErrorAlert message={t("failed")} onRetry={() => void threads.refetch()} />
        </div>
      ) : (
        <Conversation threads={threads.data} />
      )}
    </AgentCopilot>
  );
}
