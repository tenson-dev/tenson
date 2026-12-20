import type { ApiComponents } from "@tenson/api-client";
import { Button } from "@tenson/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { useAdminForm } from "../admin-form";
import { KnowledgeLocation } from "./knowledge-location";

type Result = ApiComponents["schemas"]["KnowledgeSearchResult"];

export function KnowledgeSearch({ id, close }: { id: number; close: () => void }) {
  const t = useTranslations("agent.knowledge");
  const [result, setResult] = useState<Result>();
  const { run, pending } = useApiAction();
  const form = useAdminForm({
    defaultValues: { query: "", topK: 5, minScore: null as number | null },
    onSubmit: async ({ value }) => {
      setResult(undefined);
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
        { fallbackError: t("failedAction"), onSuccess: setResult },
      );
    },
  });
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("recall")}</SheetTitle>
        </SheetHeader>
        <SheetBody aria-busy={pending}>
          <form.AppForm>
            <form.Form blocked={pending}>
              <fieldset disabled={pending} className="grid min-w-0 gap-4">
                <form.AppField
                  name="query"
                  validators={{ onChange: z.string().trim().min(1, t("enterQuery")) }}
                >
                  {(f) => <f.Textarea required label={t("question")} rows={3} maxLength={2048} />}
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
                <Button type="submit" className="justify-self-end" disabled={pending}>
                  {t("runSearch")}
                </Button>
              </fieldset>
            </form.Form>
          </form.AppForm>
          {result && (
            <div className="mt-4 divide-y">
              <output className="block pb-2 text-sm text-muted-foreground">
                {!result.hits.length ? t("noMatches") : t(`ranking.${result.rerankStatus}`)}
              </output>
              {result.hits.map((hit) => (
                <article key={`${hit.documentId}-${hit.ordinal}`} className="space-y-2 py-4">
                  <h3 className="text-sm font-medium wrap-anywhere">
                    {hit.documentName} ·{" "}
                    <KnowledgeLocation location={hit.location} ordinal={hit.ordinal} />
                  </h3>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {t("hybridScore")} {hit.hybridScore.toFixed(5)}
                    {hit.rerankScore !== null && (
                      <>
                        {" "}
                        · {t("rerankScore")} {hit.rerankScore.toFixed(5)}
                      </>
                    )}
                  </p>
                  <p className="text-sm wrap-anywhere whitespace-pre-wrap">{hit.content}</p>
                </article>
              ))}
            </div>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
