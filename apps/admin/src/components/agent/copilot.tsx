import { useRouter, type RegisteredRouter } from "@tanstack/react-router";
import { parsePartialJSON } from "@workspace/agent/client";
import { AgentDevtools, createChatHook } from "@workspace/agent/ui";
import { exportCardSchema, userListNavigation } from "@workspace/shared";
import { AgentComposer, AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import {
  AgentMessage,
  AgentStream,
  AgentStreamText,
} from "@workspace/ui/blocks/agent-stream-parts";
import { Button } from "@workspace/ui/components/button";
import { Suspense, useState } from "react";
import { useTranslations } from "use-intl";

import { copilotClient } from "../../lib/agent-client";
import { $api } from "../../lib/api";
import { QueryErrorAlert } from "../query-error-alert";
import { ExportCard } from "./export-card";
import { FeedbackThread, ReplyFeedback } from "./feedback";
import { Memories } from "./memories";
import { UserStatusApproval, UserStatusResult, UserStatusScope } from "./user-status";

const preview = userListNavigation.inputSchema.partial();
function UserPreview({ value }: { value: unknown }) {
  const t = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const data = preview.safeParse(value).data;
  if (!data) return null;
  return (
    <div className="grid gap-1 rounded-xl border p-3 text-sm">
      <strong>{t("preview")}</strong>
      {data.deptId && <span>{t("department", { id: String(data.deptId) })}</span>}
      {data.status && <span>{common(data.status === "disabled" ? "disabled" : "enabled")}</span>}
    </div>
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
        return (
          <AgentMessage user={user} author={t(user ? "you" : "title")}>
            <Parts />
            {message.role === "assistant" &&
              message.parts.some((part) => part.type === "text" && part.content.trim()) && (
                <ReplyFeedback messageId={message.id} />
              )}
          </AgentMessage>
        );
      },
    },
    partsComponents: {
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

function Conversation({ latest }: { latest?: string }) {
  const t = useTranslations("shell.copilot");
  const router = useRouter();
  const [{ useAppChat }] = useState(() => bindChat(router));
  const [threadId, setThreadId] = useState(() => latest ?? crypto.randomUUID());
  const chat = useAppChat({ threadId });
  const streaming = chat.isLoading || chat.sessionGenerating;
  return (
    <>
      <Button
        type="button"
        className="mx-6 self-start"
        size="sm"
        variant="ghost"
        disabled={streaming || chat.isHydrating}
        onClick={() => setThreadId(crypto.randomUUID())}
      >
        {t("newChat")}
      </Button>
      <AgentStream
        status={chat.isHydrating ? t("loading") : streaming ? t("generating") : undefined}
        error={
          chat.error ||
          chat.interruptErrors.length ||
          chat.interrupts.some((item) => item.errors.length)
            ? t("failed")
            : undefined
        }
      >
        <FeedbackThread value={streaming || chat.isHydrating ? null : threadId}>
          <chat.AppChat />
        </FeedbackThread>
      </AgentStream>
      <AgentComposer
        labels={{ message: t("message"), send: t("send"), stop: t("stop") }}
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
    <AgentCopilot
      title={t("title")}
      description={t("description")}
      actions={<Memories />}
      onClose={onClose}
    >
      {threads.isPending ? (
        <output className="p-6">{t("loading")}</output>
      ) : threads.isError ? (
        <div className="p-6">
          <QueryErrorAlert message={t("failed")} onRetry={() => void threads.refetch()} />
        </div>
      ) : (
        <Conversation latest={threads.data[0]?.id} />
      )}
    </AgentCopilot>
  );
}
