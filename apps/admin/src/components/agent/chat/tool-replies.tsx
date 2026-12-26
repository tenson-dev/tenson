import { UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { parsePartialJSON, type UIMessage } from "@tenson/agent/client";
import {
  delegationMetadata,
  delegationToolPrefix,
  exportCardSchema,
  knowledgeSourcesSchema,
  userListNavigation,
} from "@tenson/shared";
import { Badge } from "@tenson/ui/components/badge";
import { type ContextType, type ReactElement, useContext } from "react";
import { useTranslations } from "use-intl";

import { AutomationResult } from "../automations/automation-tools";
import {
  DocumentLocation,
  DocumentSources,
  KnowledgeSources,
  MessageKnowledgeSourcesContext,
  normalizeKnowledgeSources,
  resolveDocumentLocation,
} from "../knowledge/document-location";
import { GenericMcpToolTrace, isMcpToolName } from "../mcp/mcp-tool-cards";
import { SandboxCard } from "../sandbox/sandbox-card";
import { DelegationList } from "./delegation-trace";
import { ExportCard } from "./export-card";
import { NoticeDraftResult, ScheduledJobRunResult } from "./job-notice-tools";
import { isSystemReadonlyToolName, SystemToolTrace } from "./system-tool-cards";
import { UserStatusResult } from "./user-status";

const preview = userListNavigation.inputSchema.partial();

export function userPreview(value: unknown) {
  const data = preview.safeParse(value).data;
  return data ? <UserPreview data={data} /> : null;
}

function UserPreview({ data }: { data: ReturnType<typeof preview.parse> }) {
  const t = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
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

type Part = UIMessage["parts"][number];
type Result = Extract<Part, { type: "tool-result" }>;
type ReplyProps = { part: Extract<Part, { type: "tool-call" }>; result?: Result };
type Sources = ContextType<typeof DocumentSources>;

// Both the SDK and the regenerate target use the same decision. Keep hooks in
// the returned cards so checking visibility never calls a component directly.
function toolReply(renderReply: (props: ReplyProps, sources: Sources) => ReactElement | null) {
  function ToolReply(props: ReplyProps) {
    return renderReply(props, useContext(DocumentSources));
  }
  return Object.assign(ToolReply, { renderReply });
}

function completedReply(card: (result: Result) => ReactElement) {
  return toolReply(({ result }) => (result && result.state !== "streaming" ? card(result) : null));
}

const documentReply = toolReply(({ part }, sources) => {
  const source = resolveDocumentLocation(part.resultMetadata, sources);
  return source ? <DocumentLocation source={source} /> : null;
});

const sandboxReply = toolReply(({ part, result }) => (
  <SandboxCard metadata={part.resultMetadata} finished={!!result && result.state !== "streaming"} />
));

const searchKnowledgeReply = (() => {
  function renderReply({ part }: ReplyProps) {
    const raw = knowledgeSourcesSchema.safeParse(part.resultMetadata).data?.sources;
    const sources = raw ? normalizeKnowledgeSources(raw) : [];
    return sources.length ? <KnowledgeSources sources={sources} /> : null;
  }
  function ToolReply(props: ReplyProps) {
    const aggregated = useContext(MessageKnowledgeSourcesContext);
    if (aggregated) {
      if (props.part.id !== aggregated.anchorToolCallId || !aggregated.sources.length) return null;
      return <KnowledgeSources sources={aggregated.sources} />;
    }
    return renderReply(props);
  }
  return Object.assign(ToolReply, { renderReply });
})();

const staticReplies = {
  createMyAutomation: completedReply((result) => <AutomationResult result={result} />),
  updateMyAutomationStatus: completedReply((result) => <AutomationResult result={result} />),
  runCode: sandboxReply,
  runSkillScript: sandboxReply,
  listAttachments: documentReply,
  readAttachment: documentReply,
  searchKnowledgeBase: searchKnowledgeReply,
  exportBannedUsers: toolReply(({ part }) => {
    const card = exportCardSchema.safeParse(part.resultMetadata).data;
    return card ? <ExportCard {...card} /> : null;
  }),
  updateUserStatus: completedReply((result) => <UserStatusResult result={result} />),
  triggerScheduledJobRun: completedReply((result) => <ScheduledJobRunResult result={result} />),
  createNoticeDraft: completedReply((result) => (
    <NoticeDraftResult result={result} mode="create" />
  )),
  updateNoticeDraft: completedReply((result) => (
    <NoticeDraftResult result={result} mode="update" />
  )),
  openUsers: toolReply(({ part }) => userPreview(part.input ?? parsePartialJSON(part.arguments))),
};

const delegationReply = toolReply(({ part }) => {
  const entries = delegationMetadata.safeParse(part.resultMetadata).data?.delegations;
  return entries?.length ? <DelegationList entries={entries} /> : null;
});
const mcpReply = toolReply((props) => <GenericMcpToolTrace {...props} />);
const systemReply = toolReply((props) => <SystemToolTrace {...props} />);

function resolveReply(name: string) {
  if (Object.hasOwn(staticReplies, name)) return staticReplies[name as keyof typeof staticReplies];
  if (name.startsWith(delegationToolPrefix)) return delegationReply;
  if (isMcpToolName(name)) return mcpReply;
  if (isSystemReadonlyToolName(name)) return systemReply;
}

export const toolsComponents = new Proxy(staticReplies, {
  get(target, prop, receiver) {
    return typeof prop === "string" ? resolveReply(prop) : Reflect.get(target, prop, receiver);
  },
});

export function isVisibleAssistantMessage(message: UIMessage, sources: Sources): boolean {
  if (message.role !== "assistant") return false;
  const toolResults = new Map(
    message.parts
      .filter((part) => part.type === "tool-result")
      .map((part) => [part.toolCallId, part]),
  );
  return message.parts.some((part) => {
    if (part.type === "text" || part.type === "thinking") {
      return part.content.trim().length > 0;
    }
    if (part.type === "structured-output") {
      return userPreview(part.data ?? part.partial) !== null;
    }
    if (part.type === "tool-call") {
      const reply = resolveReply(part.name);
      return (
        !!reply && reply.renderReply({ part, result: toolResults.get(part.id) }, sources) !== null
      );
    }
    return false;
  });
}
