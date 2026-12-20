import type { ApiComponents } from "@tenson/api-client";
import { sandboxCard } from "@tenson/shared";
import { Badge } from "@tenson/ui/components/badge";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../lib/format";
import { MessageAttachments } from "./message-attachments";
import { formatAgentRunDuration } from "./run-duration";

type Executions = ApiComponents["schemas"]["AgentRunDetail"]["sandboxExecutions"];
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

export function SandboxCard({ metadata, finished }: { metadata: unknown; finished: boolean }) {
  const t = useTranslations("agent.sandbox");
  const item = sandboxCard.safeParse(metadata).data;
  return (
    <section
      aria-label={t("title")}
      className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-2" aria-live="polite">
        <strong className="font-medium">{item ? languages[item.language] : t("title")}</strong>
        <Status item={item} finished={finished} />
        {item?.truncated && <span className="text-xs text-muted-foreground">{t("truncated")}</span>}
      </header>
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
  const { formatNumber, formatBytes } = useAdminFormat();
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
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              {item.exitCode !== null && <span>{t("exit", { code: item.exitCode })}</span>}
              {item.cpuTimeMs !== undefined && (
                <span>{t("cpu", { time: duration(item.cpuTimeMs) })}</span>
              )}
              {item.peakMemoryMb !== undefined && (
                <span>{t("memory", { size: formatBytes(item.peakMemoryMb * 1024 * 1024) })}</span>
              )}
              <span>{t("output", { size: formatBytes(item.outputBytes) })}</span>
              {item.truncated && <span>{t("truncated")}</span>}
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
