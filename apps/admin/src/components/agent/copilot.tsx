import { createAgentClient, toolDefinition } from "@workspace/agent/client";
import { AgentDevtools, createChatHook } from "@workspace/agent/ui";
import { exportCardSchema } from "@workspace/shared";
import { AgentComposer, AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import {
  AgentMessage,
  AgentStream,
  AgentStreamText,
} from "@workspace/ui/blocks/agent-stream-parts";
import { Suspense, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { ExportCard } from "./export-card";

const options = createAgentClient({
  agentId: "copilot",
  clientTools: [
    toolDefinition({
      name: "exportBannedUsers",
      description: "Department audit workbook",
      resultMetadataSchema: exportCardSchema,
    }),
  ],
});
const { useAppChat } = createChatHook({
  options,
  components: {
    layout: ({ Messages }) => <Messages />,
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
  partsComponents: { text: ({ part }) => <AgentStreamText text={part.content} /> },
  toolsComponents: {
    exportBannedUsers: ({ part }) => {
      const card = exportCardSchema.safeParse(part.resultMetadata);
      return card.success ? <ExportCard {...card.data} /> : null;
    },
  },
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
        error={chat.error ? t("failed") : undefined}
      >
        <chat.AppChat />
      </AgentStream>
      <AgentComposer
        labels={{ message: t("message"), send: t("send"), stop: t("stop") }}
        streaming={streaming}
        loading={chat.isHydrating}
        onSend={(text) => void chat.sendMessage(text)}
        onStop={chat.stop}
      />
      {import.meta.env.DEV &&
        typeof location !== "undefined" &&
        AgentDevtools &&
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
