import { AlertCircleIcon, Copy01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@workspace/api-client";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { toast } from "@workspace/ui/components/toast";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../lib/format";

type Result = ApiComponents["schemas"]["AgentModelDebugResult"];
type Output = Extract<Result, { ok: true }>["response"];
export interface ModelTestRun {
  id: number;
  preview: string;
  result: Result;
  candidates: string[];
}

function Metrics({ output }: { output: Output }) {
  const t = useTranslations("agent.models.debug");
  const metrics = [];
  if ("text" in output) metrics.push(t("chars", { count: Array.from(output.text).length }));
  if ("inputTokens" in output && output.inputTokens !== undefined)
    metrics.push(t("inputTokens", { count: output.inputTokens }));
  if ("outputTokens" in output && output.outputTokens !== undefined)
    metrics.push(t("outputTokens", { count: output.outputTokens }));
  if (output.type === "embedding") metrics.push(t("dimension", { count: output.embedding.length }));
  if (output.type === "similarity") metrics.push(t("dimension", { count: output.dimension }));
  if ("results" in output) metrics.push(t("count", { count: output.results.length }));
  return (
    <>
      {metrics.map((metric) => (
        <Badge variant="secondary" key={metric}>
          {metric}
        </Badge>
      ))}
    </>
  );
}

function Failure({ result }: { result: Extract<Result, { ok: false }> }) {
  const t = useTranslations("agent.models.debug");
  const { error, status } = result;
  const hint =
    status === 401 || status === 403
      ? "unauthorized"
      : status === 429
        ? "limited"
        : status === 400 || status === 404 || status === 422
          ? "rejected"
          : null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
    >
      <HugeiconsIcon aria-hidden icon={AlertCircleIcon} className="mt-0.5 size-4 shrink-0" />
      <span>
        {error === "upstream" ? t(error, { status: status! }) : t(error)} {hint ? t(hint) : null}
      </span>
    </div>
  );
}

function JsonView({ value }: { value: string }) {
  return (
    <ScrollArea className="max-h-72 rounded-lg border bg-background">
      <pre className="p-3 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap">
        {value}
      </pre>
    </ScrollArea>
  );
}

export function ModelDebugResults({ history }: { history: ModelTestRun[] }) {
  const t = useTranslations("agent.models.debug");
  const { formatNumber } = useAdminFormat();
  const [selected, setSelected] = useState<number>();
  const [tab, setTab] = useState("response");
  const section = useRef<HTMLElement>(null);
  const latest = history[0]!;
  useEffect(() => {
    section.current?.scrollIntoView({ block: "nearest" });
  }, [latest]);
  const current = history.find((item) => item.id === selected) ?? latest;
  const { result, preview, candidates } = current;
  const output = result.ok ? result.response : result;
  const json = JSON.stringify(
    "results" in output
      ? {
          ...output,
          results: output.results.map((row) => ({ ...row, content: candidates[row.index] })),
        }
      : output,
    null,
    2,
  );
  async function copy() {
    try {
      await navigator.clipboard.writeText(json);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  }
  return (
    <section
      ref={section}
      className="min-w-0 scroll-mb-4 space-y-3 rounded-xl border bg-muted/20 p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("results")}</h3>
        <Button type="button" size="xs" variant="ghost" onClick={copy}>
          <HugeiconsIcon aria-hidden icon={Copy01Icon} />
          {t("copy")}
        </Button>
      </div>
      {history.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted-foreground">{t("history")}</span>
          {history.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="xs"
              variant={item === current ? "secondary" : "outline"}
              aria-pressed={item === current}
              onClick={() => setSelected(item.id)}
            >
              {t("runNumber", { n: item.id })}
            </Button>
          ))}
        </div>
      ) : null}
      <output className="flex flex-wrap items-center gap-2">
        <DictBadge variant={result.ok ? "success" : "destructive"}>
          {t(result.ok ? "success" : "failure")}
        </DictBadge>
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatNumber(result.elapsedMs, { style: "unit", unit: "millisecond" })}
        </span>
        {result.ok ? <Metrics output={result.response} /> : null}
      </output>
      {!result.ok ? <Failure result={result} /> : null}
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value) setTab(value);
        }}
      >
        <TabsList variant="line" aria-label={t("results")}>
          <TabsTrigger value="response">{t("response")}</TabsTrigger>
          <TabsTrigger value="request">{t("request")}</TabsTrigger>
        </TabsList>
        <TabsContent value="response" className="min-w-0 space-y-3">
          {result.ok && "results" in result.response ? (
            <ol className="space-y-1.5">
              {result.response.results.map(({ index, score }, i) => (
                <li
                  key={index}
                  className="flex items-start gap-3 rounded-lg border bg-background px-3 py-2 text-sm"
                >
                  <span className="text-xs font-medium text-muted-foreground tabular-nums">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 wrap-anywhere">{candidates[index]}</span>
                  {result.response.type === "similarity" ? (
                    <span
                      aria-hidden
                      className="mt-2 h-1.5 w-1/4 shrink-0 overflow-hidden rounded-full bg-muted"
                    >
                      <span
                        className={
                          score < 0
                            ? "block h-full rounded-full bg-muted-foreground"
                            : "block h-full rounded-full bg-primary"
                        }
                        style={{ width: Math.abs(score) * 100 + "%" }}
                      />
                    </span>
                  ) : null}
                  <span className="font-mono text-xs tabular-nums">
                    {formatNumber(score, { maximumFractionDigits: 4, minimumFractionDigits: 4 })}
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
          <JsonView value={json} />
        </TabsContent>
        <TabsContent value="request">
          <JsonView value={preview} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
