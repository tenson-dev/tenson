import { ArrowUpRight01Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { FileTypeIcon } from "@tenson/ui/blocks/file-type-icon";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { useAdminForm } from "../admin-form";
import { KnowledgeLocation } from "./knowledge-location";

export type KnowledgeSearchResult = ApiComponents["schemas"]["KnowledgeSearchResult"];

export interface KnowledgeSearchDraft {
  query: string;
  topK: number;
  minScore: number | null;
}

export const defaultKnowledgeSearchDraft: KnowledgeSearchDraft = {
  query: "",
  topK: 5,
  minScore: null,
};

function rerankBadgeVariant(score: number) {
  if (score >= 0.5) return "success" as const;
  if (score >= 0.1) return "info" as const;
  return "secondary" as const;
}

export function KnowledgeSearchPanel({
  id,
  rerankModelName,
  draft,
  result,
  onDraftChange,
  onResultChange,
  onOpenChunk,
}: {
  id: number;
  rerankModelName?: string;
  draft: KnowledgeSearchDraft;
  result?: KnowledgeSearchResult;
  onDraftChange: (next: KnowledgeSearchDraft) => void;
  onResultChange: (next?: KnowledgeSearchResult) => void;
  onOpenChunk?: (documentId: number, ordinal: number) => void;
}) {
  const t = useTranslations("agent.knowledge");
  const { run, pending } = useApiAction();
  const form = useAdminForm({
    defaultValues: draft,
    onSubmit: async ({ value }) => {
      const nextDraft: KnowledgeSearchDraft = {
        query: value.query,
        topK: value.topK,
        minScore: value.minScore,
      };
      onDraftChange(nextDraft);
      onResultChange(undefined);
      await run(
        (api) =>
          api.POST("/api/agents/knowledge/{id}/search", {
            params: { path: { id } },
            body: {
              query: value.query.trim(),
              topK: value.topK,
              minScore: value.minScore ?? undefined,
            },
          }),
        { fallbackError: t("failedAction"), onSuccess: onResultChange },
      );
    },
  });

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[340px_1fr]">
      <section className="space-y-4 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="secondary" className="max-w-full font-normal">
            <span className="truncate">
              {rerankModelName
                ? t("retrievalPipelineRerank", { name: rerankModelName })
                : t("retrievalPipelineHybrid")}
            </span>
          </Badge>
        </div>
        <form.AppForm>
          <form.Form blocked={pending}>
            <fieldset disabled={pending} className="grid min-w-0 gap-4">
              <form.AppField
                name="query"
                validators={{ onChange: z.string().trim().min(1, t("enterQuery")) }}
              >
                {(f) => <f.Textarea required label={t("question")} rows={4} maxLength={2048} />}
              </form.AppField>
              <div className="grid grid-cols-2 gap-3">
                <form.AppField
                  name="topK"
                  validators={{
                    onChange: z
                      .int(t("invalidTopK"))
                      .min(1, t("invalidTopK"))
                      .max(20, t("invalidTopK")),
                  }}
                >
                  {(f) => <f.Number required label="Top-K" min={1} max={20} />}
                </form.AppField>
                <form.AppField name="minScore">
                  {(f) => (
                    <f.Number
                      label={t("minScore")}
                      min={0}
                      max={1}
                      step={0.01}
                      format={{ maximumFractionDigits: 3 }}
                    />
                  )}
                </form.AppField>
              </div>
              <Button type="submit" className="w-full" disabled={pending}>
                <HugeiconsIcon aria-hidden="true" icon={Search01Icon} strokeWidth={2} />
                {t("runSearch")}
              </Button>
            </fieldset>
          </form.Form>
        </form.AppForm>
      </section>

      <section aria-busy={pending} className="min-w-0 space-y-3">
        {pending ? (
          <div className="space-y-3">
            {[1, 2, 3].map((item) => (
              <div key={item} className="space-y-3 rounded-xl border bg-card p-4">
                <div className="flex items-center justify-between gap-3">
                  <Skeleton className="h-4 w-56" />
                  <Skeleton className="h-5 w-24 rounded-full" />
                </div>
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-4/5" />
              </div>
            ))}
          </div>
        ) : !result ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-muted/20 px-6 py-14 text-center">
            <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <HugeiconsIcon aria-hidden="true" icon={Search01Icon} className="size-5" />
            </div>
            <h2 className="text-sm font-medium text-foreground">{t("retrievalEmptyTitle")}</h2>
            <p className="mt-1 max-w-md text-xs text-muted-foreground">
              {t("retrievalEmptyDescription")}
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <output className="text-sm text-muted-foreground">
                {!result.hits.length ? t("noMatches") : t(`ranking.${result.rerankStatus}`)}
              </output>
              {result.hits.length > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t("matchCount", { count: result.hits.length })}
                </span>
              )}
            </div>
            {result.hits.length > 0 && (
              <div className="space-y-3">
                {result.hits.map((hit, index) => (
                  <article
                    key={`${hit.documentId}-${hit.ordinal}`}
                    className="space-y-2.5 rounded-xl border bg-card p-4 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                          #{index + 1}
                        </span>
                        <FileTypeIcon fileName={hit.documentName} size={16} />
                        <h3 className="min-w-0 text-sm font-medium wrap-anywhere">
                          {hit.documentName}{" "}
                          <span className="font-normal text-muted-foreground">
                            · <KnowledgeLocation location={hit.location} ordinal={hit.ordinal} />
                          </span>
                        </h3>
                      </div>
                      {onOpenChunk && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => onOpenChunk(hit.documentId, hit.ordinal)}
                        >
                          {t("viewInDocument")}
                          <HugeiconsIcon
                            aria-hidden="true"
                            icon={ArrowUpRight01Icon}
                            strokeWidth={2}
                          />
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                      {hit.rerankScore !== null && (
                        <DictBadge variant={rerankBadgeVariant(hit.rerankScore)}>
                          {t("rerankScore")} {hit.rerankScore.toFixed(4)}
                        </DictBadge>
                      )}
                      <span className="text-muted-foreground">
                        {t("hybridScore")} {hit.hybridScore.toFixed(5)}
                      </span>
                    </div>
                    <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/90">
                      {hit.content}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
