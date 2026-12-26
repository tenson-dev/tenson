import type { ApiComponents } from "@tenson/api-client";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { useTranslations } from "use-intl";

type Run = ApiComponents["schemas"]["EvaluationRun"];
type Attribution = Pick<Run, "definitionVersionNumber"> &
  Partial<Pick<Run, "isDraft" | "baseVersionNumber">>;

export function useDraftLabel() {
  const t = useTranslations("agent");
  return (base: number | null) =>
    base === null ? t("definitions.draft") : t("evaluations.draftBasedOn", { number: base });
}

export function EvaluationVersion({ run }: { run: Attribution }) {
  const draftLabel = useDraftLabel();
  const t = useTranslations("agent.evaluations");
  return (
    <DictBadge variant={run.isDraft ? "secondary" : "default"}>
      {run.isDraft
        ? draftLabel(run.baseVersionNumber ?? null)
        : run.definitionVersionNumber === null
          ? t("unattributed")
          : `v${run.definitionVersionNumber}`}
    </DictBadge>
  );
}
