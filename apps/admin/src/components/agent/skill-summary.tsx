import type { ApiComponents } from "@tenson/api-client";
import { Badge } from "@tenson/ui/components/badge";
import { useTranslations } from "use-intl";

export type Skill = ApiComponents["schemas"]["AgentSkill"];

export function SkillBadges({ item }: { item: Skill }) {
  const t = useTranslations("agent.skills");
  const source = t(item.sourceKind);
  return (
    <>
      <Badge variant="outline">{source}</Badge>
      {item.version && (
        <Badge className="max-w-full" variant="secondary">
          <span className="truncate">{item.version}</span>
        </Badge>
      )}
    </>
  );
}

export function SkillSummary({
  item,
  sandboxEnabled,
  action,
}: {
  item: Skill;
  sandboxEnabled: boolean | undefined;
  action?: React.ReactNode;
}) {
  const t = useTranslations("agent.skills");
  return (
    <div className="flex flex-1 flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-sm font-semibold text-primary transition-opacity group-data-disabled:opacity-65"
        >
          {Array.from(item.name)[0]!.toUpperCase()}
        </span>
        <div className="min-w-0 flex-1 transition-opacity group-data-disabled:opacity-65">
          <h3 className="truncate text-sm font-semibold" title={item.name}>
            {item.name}
          </h3>
          {item.name !== item.slug && (
            <code className="block truncate text-[11px] text-muted-foreground">{item.slug}</code>
          )}
        </div>
        {action}
      </div>
      <p
        className="line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground transition-opacity group-data-disabled:opacity-65"
        title={item.description}
      >
        {item.description}
      </p>
      <div className="mt-auto flex flex-wrap items-center gap-1.5 transition-opacity group-data-disabled:opacity-65">
        <SkillBadges item={item} />
        {item.hasScripts && sandboxEnabled !== undefined && (
          <Badge variant="secondary" className="max-w-full whitespace-normal">
            {t(sandboxEnabled ? "scriptsReady" : "archivedScripts")}
          </Badge>
        )}
      </div>
    </div>
  );
}
