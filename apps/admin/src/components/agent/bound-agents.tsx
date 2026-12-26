import type { ApiComponents } from "@tenson/api-client";
import { Badge } from "@tenson/ui/components/badge";
import { useTranslations } from "use-intl";

export function BoundAgents({
  agents,
}: {
  agents: ApiComponents["schemas"]["AgentSkill"]["boundAgents"];
}) {
  const t = useTranslations("agent");
  if (!agents.length) return t("skills.noAgents");
  return agents.map(({ slug, name, published, draft }) => (
    <Badge key={slug} variant="outline" className="max-w-full">
      <span className="truncate">{name}</span>
      <span>
        {[published && t("definitions.published"), draft && t("definitions.draft")]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </Badge>
  ));
}
