import {
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  Clock01Icon,
  ComputerTerminal01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { sandboxCard } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Badge } from "@tenson/ui/components/badge";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@tenson/ui/components/code-block";
import { Spinner } from "@tenson/ui/components/spinner";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@tenson/ui/components/trace";
import { useTranslations } from "use-intl";
import type { z } from "zod";

import { useAdminFormat } from "../../../lib/i18n/format";
import { MessageAttachments } from "../attachments/message-attachments";
import { formatAgentRunDuration } from "../runs/run-duration";

type Executions = ApiComponents["schemas"]["AgentRunDetail"]["sandboxExecutions"];
// Chat renders released files directly. Resource measurements are shown when
// present, while Agent Run and Audit Log always require the complete summary.
const chatCard = sandboxCard
  .omit({ toolCallId: true, outputFileCount: true, outputFileIds: true })
  .partial({ durationMs: true, outputBytes: true });

const languages = { python: "Python", javascript: "JavaScript" };

function resolveStatus(
  item: Pick<Executions[number], "timedOut" | "ok"> | undefined,
  finished: boolean,
) {
  if (item?.timedOut) return "timedOut" as const;
  if (item?.ok) return "completed" as const;
  if (item || finished) return "error" as const;
  return "running" as const;
}

function Status({
  item,
  finished,
}: {
  item?: Pick<Executions[number], "timedOut" | "ok">;
  finished: boolean;
}) {
  const t = useTranslations("agent.sandbox");
  const status = resolveStatus(item, finished);
  const variant =
    status === "completed"
      ? "success"
      : status === "error"
        ? "destructive"
        : status === "timedOut"
          ? "warning"
          : "info";
  return (
    <DictBadge className="py-0 text-[11px]" variant={variant}>
      {t(status)}
    </DictBadge>
  );
}

function ScriptLabel({ item }: { item: Pick<Executions[number], "skillSlug" | "scriptPath"> }) {
  if (!item.skillSlug || !item.scriptPath) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs wrap-anywhere">
      <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-medium">
        {item.skillSlug}
      </Badge>
      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
        {item.scriptPath}
      </code>
    </div>
  );
}

function Metrics({
  item,
}: {
  item: Pick<
    z.output<typeof chatCard>,
    "exitCode" | "cpuTimeMs" | "peakMemoryMb" | "outputBytes" | "truncated"
  >;
}) {
  const t = useTranslations("agent.sandbox");
  const { formatNumber, formatBytes } = useAdminFormat();
  const duration = (ms: number) => formatAgentRunDuration(ms, formatNumber, "");
  const parts: string[] = [];
  if (item.exitCode !== null) parts.push(t("exit", { code: item.exitCode }));
  if (item.cpuTimeMs !== undefined) parts.push(t("cpu", { time: duration(item.cpuTimeMs) }));
  if (item.peakMemoryMb !== undefined) {
    parts.push(t("memory", { size: formatBytes(item.peakMemoryMb * 1024 * 1024) }));
  }
  if (item.outputBytes !== undefined) {
    parts.push(t("output", { size: formatBytes(item.outputBytes) }));
  }
  if (!parts.length && !item.truncated) return null;
  return (
    <>
      {parts.map((text, index) => (
        <span key={text} className="inline-flex items-center gap-1.5 tabular-nums">
          {index > 0 ? (
            <span aria-hidden="true" className="text-border">
              ·
            </span>
          ) : null}
          {text}
        </span>
      ))}
      {item.truncated ? (
        <Badge
          variant="outline"
          className="h-4.5 px-1.5 text-[10px] text-amber-700 dark:text-amber-400"
        >
          {t("truncated")}
        </Badge>
      ) : null}
    </>
  );
}

function OutputStream({
  label,
  content,
  tone,
  defaultOpen,
}: {
  label: string;
  content: string;
  tone: "stdout" | "stderr";
  defaultOpen: boolean;
}) {
  const isError = tone === "stderr";
  return (
    <TraceCollapsible defaultOpen={defaultOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={isError ? "error" : undefined} className="text-xs">
          <TraceTitle>{label}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CodeBlock size="sm" variant={isError ? "destructive" : "default"}>
          <CodeBlockHeader>
            <CodeBlockTitle>{label}</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={content} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent wrap className="max-h-56">
            {content}
          </CodeBlockContent>
        </CodeBlock>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export function SandboxCard({ metadata, finished }: { metadata: unknown; finished: boolean }) {
  const t = useTranslations("agent.sandbox");
  const { formatNumber } = useAdminFormat();
  const item = chatCard.safeParse(metadata).data;
  const status = resolveStatus(item, finished);
  const running = status === "running";
  const failed = status === "error" || status === "timedOut";
  const hasDetails = Boolean(
    item && (item.skillSlug || item.scriptPath || item.stdout || item.stderr || item.truncated),
  );
  const durationLabel =
    item?.durationMs !== undefined
      ? formatAgentRunDuration(item.durationMs, formatNumber, "")
      : undefined;
  const lineStatus = running ? "running" : failed ? "error" : undefined;
  const statusIcon = running ? (
    <Spinner className="size-3.5" />
  ) : status === "error" ? (
    <HugeiconsIcon aria-hidden="true" icon={AlertCircleIcon} strokeWidth={2} />
  ) : status === "timedOut" ? (
    <HugeiconsIcon aria-hidden="true" icon={Clock01Icon} strokeWidth={2} />
  ) : status === "completed" ? (
    <HugeiconsIcon aria-hidden="true" icon={CheckmarkCircle01Icon} strokeWidth={2} />
  ) : (
    <HugeiconsIcon aria-hidden="true" icon={ComputerTerminal01Icon} strokeWidth={2} />
  );

  const summaryLine = (
    <TraceLine status={lineStatus} className="text-xs">
      <TraceIcon>{statusIcon}</TraceIcon>
      <TraceTitle>{item ? languages[item.language] : t("title")}</TraceTitle>
      <TraceDescription className="inline-flex items-center gap-1.5">
        <span>{t(status)}</span>
        {item?.exitCode !== null && item?.exitCode !== undefined && item.exitCode !== 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{t("exit", { code: item.exitCode })}</span>
          </>
        ) : null}
        {durationLabel ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{durationLabel}</span>
          </>
        ) : null}
      </TraceDescription>
    </TraceLine>
  );

  return (
    <Trace aria-label={t("title")} className="gap-2">
      {hasDetails && item ? (
        <TraceCollapsible defaultOpen={failed}>
          <TraceCollapsibleTrigger aria-live="polite">{summaryLine}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent keepMounted>
            <Trace className="gap-2">
              <ScriptLabel item={item} />
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <Metrics item={item} />
              </div>
              {item.stdout ? (
                <OutputStream
                  content={item.stdout}
                  defaultOpen={false}
                  label={t("stdout")}
                  tone="stdout"
                />
              ) : null}
              {item.stderr ? (
                <OutputStream
                  content={item.stderr}
                  defaultOpen={!item.ok}
                  label={t("stderr")}
                  tone="stderr"
                />
              ) : null}
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        <div aria-live="polite">{summaryLine}</div>
      )}
      {item && item.files.length > 0 ? (
        <div className="pt-0.5 pl-6">
          <MessageAttachments
            threadId={item.threadId}
            messageId={item.messageId}
            attachments={item.files}
          />
        </div>
      ) : null}
    </Trace>
  );
}

export function SandboxSummaries({ items }: { items: Executions }) {
  const t = useTranslations("agent.sandbox");
  const { formatNumber } = useAdminFormat();
  if (!items.length) return null;
  const duration = (ms: number) => formatAgentRunDuration(ms, formatNumber, "");
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{t("title")}</h3>
      <ol className="divide-y rounded-xl border bg-card">
        {items.map((item) => (
          <li key={item.toolCallId} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-xs font-semibold">{languages[item.language]}</strong>
              <Status item={item} finished />
              <span className="ms-auto text-xs text-muted-foreground tabular-nums">
                {duration(item.durationMs)}
              </span>
            </div>
            <ScriptLabel item={item} />
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <Metrics item={item} />
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="text-border">
                  ·
                </span>
                {t("files", { count: item.outputFileCount })}{" "}
                {item.outputFileIds.map((id) => "#" + id).join(", ")}
              </span>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
