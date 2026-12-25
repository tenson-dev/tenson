import type { ApiComponents } from "@tenson/api-client";
import { useTranslations } from "use-intl";

export function KnowledgeLocation({
  ordinal,
  location,
  headingPath,
}: Pick<ApiComponents["schemas"]["KnowledgeChunk"], "ordinal" | "location" | "headingPath">) {
  const t = useTranslations("agent.knowledge");
  const { sheet, unit, start, end } = location;
  return (
    <span>
      {t("chunk", { number: ordinal })} · {sheet} {t(`unit.${unit}`)} {start}
      {start !== end && `–${end}`}
      {headingPath.length > 0 && ` · ${headingPath.join(" > ")}`}
    </span>
  );
}
