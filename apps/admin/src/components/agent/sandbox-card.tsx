import type { ApiComponents } from "@tenson/api-client";
import { sandboxCard } from "@tenson/shared";
import { Badge } from "@tenson/ui/components/badge";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useTranslations } from "use-intl";
import type { z } from "zod";

import { useAdminFormat } from "../../lib/format";
import { MessageAttachments } from "./message-attachments";
import { formatAgentRunDuration } from "./run-duration";

type Executions = ApiComponents["schemas"]["AgentRunDetail"]["sandboxExecutions"];
// Chat renders released files directly. Resource measurements are shown when
// present, while Agent Run and Audit Log always require the complete summary.
const chatCard = sandboxCard
  .omit({ toolCallId: true, outputFileCount: true, outputFileIds: true })
  .partial({ durationMs: true, outputBytes: true });

const languages = { python: "Python", javascript: "JavaScript" };
function Status({
  item,
  finished,
}: {
  item?: Pick<Executions[number], "timedOut" | "ok">;
  finished: boolean;
}) {
  const t = useTranslations("agent.sandbox");
  const status = item?.timedOut
    ? "timedOut"
    : item?.ok
      ? "completed"
      : item || finished
        ? "error"
        : "running";
  return (
    <Badge variant={status === "error" || status === "timedOut" ? "destructive" : "secondary"}>
      {t(status)}
    </Badge>
  );
}

function ScriptLabel({ item }: { item: Pick<Executions[number], "skillSlug" | "scriptPath"> }) {
  if (!item.skillSlug || !item.scriptPath) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs wrap-anywhere">
      <Badge variant="outline">{item.skillSlug}</Badge>
      <code>{item.scriptPath}</code>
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
  return (
    <>
      {item.exitCode !== null && <span>{t("exit", { code: item.exitCode })}</span>}
      {item.cpuTimeMs !== undefined && <span>{t("cpu", { time: duration(item.cpuTimeMs) })}</span>}
      {item.peakMemoryMb !== undefined && (
        <span>{t("memory", { size: formatBytes(item.peakMemoryMb * 1024 * 1024) })}</span>
      )}
      {item.outputBytes !== undefined && (
        <span>{t("output", { size: formatBytes(item.outputBytes) })}</span>
      )}
      {item.truncated && <span>{t("truncated")}</span>}
    </>
  );
}

export function SandboxCard({ metadata, finished }: { metadata: unknown; finished: boolean }) {
  const t = useTranslations("agent.sandbox");
  const { formatNumber } = useAdminFormat();
  const item = chatCard.safeParse(metadata).data;
  return (
    <section
      aria-label={t("title")}
      className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-2" aria-live="polite">
        <strong className="font-medium">{item ? languages[item.language] : t("title")}</strong>
        <Status item={item} finished={finished} />
        {item?.durationMs !== undefined && (
          <span className="ms-auto tabular-nums">
            {formatAgentRunDuration(item.durationMs, formatNumber, "")}
          </span>
        )}
      </header>
      {item && (
        <>
          <ScriptLabel item={item} />
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <Metrics item={item} />
          </div>
        </>
      )}
      {item &&
        (["stdout", "stderr"] as const).map(
          (key) =>
            item[key] && (
              <details key={key} open={key === "stderr" && !item.ok}>
                <summary className="cursor-pointer text-xs font-medium">{t(key)}</summary>
                <ScrollArea className="mt-2 max-h-52 rounded-md bg-background">
                  <pre className="p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
                    {item[key]}
                  </pre>
                </ScrollArea>
              </details>
            ),
        )}
      {!!item?.files.length && (
        <MessageAttachments
          threadId={item.threadId}
          messageId={item.messageId}
          attachments={item.files}
        />
      )}
    </section>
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
      <ol className="divide-y rounded-xl border">
        {items.map((item) => (
          <li key={item.toolCallId} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{languages[item.language]}</strong>
              <Status item={item} finished />
              <span className="ms-auto tabular-nums">{duration(item.durationMs)}</span>
            </div>
            <ScriptLabel item={item} />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              <Metrics item={item} />
              <span>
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
