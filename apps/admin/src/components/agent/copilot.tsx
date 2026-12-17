import { AgentDevtools, createChatHook } from "@workspace/agent/ui";
import { AgentComposer, AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import {
  AgentMessage,
  AgentStream,
  AgentStreamText,
} from "@workspace/ui/blocks/agent-stream-parts";
import { Suspense, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { options, UserStatusApproval, UserStatusResult, UserStatusScope } from "./user-status";

const { useAppChat } = createChatHook({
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
      const user = message.role === "user";
      return (
        <AgentMessage user={user} author={t(user ? "you" : "title")}>
          <Parts />
        </AgentMessage>
      );
    },
  },
  toolsComponents: { updateUserStatus: UserStatusResult },
  interruptsComponents: {
    generic: { userStatusScope: UserStatusScope },
    tools: { updateUserStatus: UserStatusApproval },
  },
  partsComponents: { text: ({ part }) => <AgentStreamText text={part.content} /> },
});

function Conversation({ latest }: { latest?: string }) {
  const t = useTranslations("shell.copilot");
  const [threadId] = useState(() => latest ?? crypto.randomUUID());
  const chat = useAppChat({ threadId });
  const streaming = chat.isLoading || chat.sessionGenerating;
  return (
    <>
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
        <chat.AppChat />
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
    <AgentCopilot title={t("title")} description={t("description")} onClose={onClose}>
      {threads.isPending ? (
        <output className="p-6">{t("loading")}</output>
      ) : threads.isError ? (
        <p className="p-6" role="alert">
          {t("failed")}
        </p>
      ) : (
        <Conversation latest={threads.data[0]?.id} />
      )}
    </AgentCopilot>
  );
}
