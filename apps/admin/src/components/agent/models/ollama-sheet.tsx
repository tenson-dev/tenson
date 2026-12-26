import {
  AlertCircleIcon,
  Download04Icon,
  LinkSquare02Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PERMISSIONS } from "@tenson/shared";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { Input } from "@tenson/ui/components/input";
import { Progress } from "@tenson/ui/components/progress";
import {
  Sheet,
  SheetBody,
  SheetHeader,
  SheetTitle,
  SheetContent,
  SheetDescription,
} from "@tenson/ui/components/sheet";
import { useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { useAdminFormat } from "../../../lib/i18n/format";
import { Can } from "../../auth/can";
import { useAdminForm } from "../../form/admin-form";
import { ProviderMark } from "./model-provider-picker";

const progressEvent = z.object({
  status: z.string(),
  total: z.number().positive().optional(),
  completed: z.number().nonnegative().optional(),
});

// Ollama 按层报告字节数。网络分块可能拆开一行，也可能合并多行，只有 success 才代表安装完成。
async function readPull(body: ReadableStream<Uint8Array>, report: (value: number | null) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      const lines = (pending + decoder.decode(value, { stream: !done })).split("\n");
      pending = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = progressEvent.parse(JSON.parse(line));
        complete = event.status === "success";
        if (complete) continue;
        report(
          event.total
            ? Math.min(100, Math.floor((100 * (event.completed ?? 0)) / event.total))
            : null,
        );
      }
      if (done) {
        if (!complete) throw new Error("Incomplete Ollama download");
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function OllamaSheet() {
  const [active, setActive] = useState(false);
  const t = useTranslations("agent.models.ollama");
  const refresh = useTranslations("shell");
  const { formatBytes } = useAdminFormat();
  const { dateTime } = useFormatter();
  const query = $api.useQuery(
    "get",
    "/api/agents/models/ollama",
    {},
    { enabled: active, retry: false },
  );
  const { data, isFetching } = query;
  const available = !!data?.version && !query.isError;
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const pull = useApiAction();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const form = useAdminForm({
    defaultValues: { model: "" },
    listeners: { onChange: () => setError("") },
    onSubmit: async ({ value: { model }, formApi }) => {
      if (!model.trim() || !available) return;
      const controller = new AbortController();
      request.current = controller;
      setError("");
      setProgress(null);
      await pull.run(
        async (api) => {
          const result = await api.POST("/api/agents/models/ollama/pull", {
            body: { model: model.trim() },
            parseAs: "stream",
            signal: controller.signal,
          });
          if (result.response.ok) {
            try {
              await readPull(result.response.body!, setProgress);
            } catch (error) {
              controller.abort();
              throw error;
            }
          }
          return result;
        },
        {
          fallbackError: t("failed"),
          networkError: t("failed"),
          notifyError: setError,
          successMessage: t("success"),
          onSuccess: async () => {
            formApi.reset();
            await query.refetch();
          },
        },
      );
      request.current = null;
    },
  });
  function reload(label: string) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={isFetching}
        onClick={() => void query.refetch()}
      >
        <HugeiconsIcon
          aria-hidden
          icon={RefreshIcon}
          className={isFetching ? "animate-spin" : undefined}
        />
        {label}
      </Button>
    );
  }
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setActive(true)}>
        <ProviderMark id="ollama" compact />
        Ollama{pull.pending && progress !== null ? " " + progress + "%" : null}
      </Button>
      <Sheet open={active} onOpenChange={setActive}>
        <SheetContent
          side="right"
          className="data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        >
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted">
                <ProviderMark id="ollama" size="sm" />
              </span>
              Ollama
            </SheetTitle>
            <SheetDescription>{t("description")}</SheetDescription>
          </SheetHeader>
          <SheetBody className="space-y-4 px-4 sm:px-6">
            <section className="space-y-4 rounded-xl border bg-muted/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <h2 className="text-sm font-semibold">{t("status")}</h2>
                  <p className="text-xs text-muted-foreground">
                    {available || query.isPending ? t("hint") : t("offline")}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <output
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${query.isPending ? "bg-muted text-muted-foreground" : available ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-destructive/10 text-destructive"}`}
                  >
                    <span
                      className={`size-1.5 rounded-full bg-current ${query.isPending ? "animate-pulse" : ""}`}
                    />
                    {query.isPending
                      ? t("checking")
                      : available
                        ? t("online") + " · v" + data.version
                        : t("unavailable")}
                  </output>
                  {reload(t("check"))}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3.5">
                <div className="min-w-0 space-y-0.5">
                  <h2 className="text-sm font-semibold">{t("address")}</h2>
                  <p className="text-xs text-muted-foreground">{t("configured")}</p>
                </div>
                <Input
                  aria-label={t("address")}
                  value={data?.address ?? ""}
                  readOnly
                  className="bg-background font-mono text-xs sm:max-w-72"
                />
              </div>
            </section>
            <Can permission={PERMISSIONS.AGENT_MODEL_PULL}>
              <section className="space-y-3 rounded-xl border bg-muted/20 p-4">
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold">{t("pull")}</h2>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t("instructions")}{" "}
                    <a
                      href="https://ollama.com/search"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      {t("library")}{" "}
                      <HugeiconsIcon aria-hidden icon={LinkSquare02Icon} className="size-3" />
                    </a>
                  </p>
                </div>
                <form.AppForm>
                  <form.Form
                    className="flex items-start gap-2"
                    blocked={!available || pull.pending}
                  >
                    <form.AppField name="model">
                      {(field) => (
                        <>
                          <field.Text
                            required
                            label={t("name")}
                            fieldClassName="min-w-0 flex-1"
                            labelClassName="sr-only"
                            className="bg-background font-mono text-xs"
                            autoComplete="off"
                            maxLength={256}
                            placeholder="qwen2.5:0.5b"
                            disabled={pull.pending}
                          />
                          <Button
                            type="submit"
                            className="shrink-0"
                            disabled={!available || !field.state.value.trim() || pull.pending}
                          >
                            <HugeiconsIcon
                              aria-hidden
                              icon={pull.pending ? RefreshIcon : Download04Icon}
                              className={pull.pending ? "animate-spin" : undefined}
                            />
                            {pull.pending ? t("pulling") : t("download")}
                          </Button>
                        </>
                      )}
                    </form.AppField>
                  </form.Form>
                </form.AppForm>
                {pull.pending ? (
                  <div className="space-y-1.5 rounded-lg border bg-background p-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <output className="tabular-nums">
                        {progress === null ? t("pulling") : t("layer", { percent: progress })}
                      </output>
                    </div>
                    <Progress aria-label={t("pulling")} value={progress} />
                  </div>
                ) : null}
                {error ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
                  >
                    <HugeiconsIcon
                      aria-hidden
                      icon={AlertCircleIcon}
                      className="mt-0.5 size-4 shrink-0"
                    />
                    <span>{error}</span>
                  </div>
                ) : null}
              </section>
            </Can>
            <section className="space-y-3 rounded-xl border bg-muted/20 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold">{t("installed")}</h2>
                  {available && data.models.length ? (
                    <Badge variant="secondary" className="tabular-nums">
                      {data.models.length}
                    </Badge>
                  ) : null}
                </div>
                {reload(refresh("refresh"))}
              </div>
              {available && data.models.length ? (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {data.models.map((item) => (
                    <article
                      key={item.name}
                      className="min-w-0 rounded-lg border bg-background px-3.5 py-2.5 shadow-xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <h3 className="font-mono text-xs font-medium break-all text-foreground">
                          {item.name}
                        </h3>
                        <p className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                          <span>{formatBytes(item.size)}</span>
                          <span aria-hidden>·</span>
                          <time dateTime={item.modified_at}>
                            {dateTime(new Date(item.modified_at), { dateStyle: "medium" })}
                          </time>
                        </p>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed bg-background py-6 text-center text-sm text-muted-foreground">
                  {query.isPending ? t("checking") : available ? t("none") : t("offline")}
                </div>
              )}
            </section>
          </SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}
