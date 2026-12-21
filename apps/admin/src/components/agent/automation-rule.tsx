import {
  ArrowDown01Icon,
  Clock01Icon,
  Delete02Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PlayIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@tenson/ui/components/dropdown-menu";
import { Switch } from "@tenson/ui/components/switch";
import { cn } from "@tenson/ui/lib/utils";
import { useLocale, useTranslations } from "use-intl";

import { useHasPermission } from "../../lib/authz";
import { formatDateTime, useAdminDateTime } from "../../lib/date";
import { Can } from "../can";
import { AutomationHistory, statusDot } from "./automation-history";
import { Schedule, type Automation } from "./automation-schedule";
import { getAgentRunStatusLabelKey } from "./run-detail-sheet";

export type RuleAction = { kind: "run" | "test" | "delete"; rule: Automation };

function NextRun({ rule, className }: { rule: Automation; className?: string }) {
  const t = useTranslations("agent.automations");
  const locale = useLocale();
  return (
    <span className={cn("tabular-nums", className)}>
      {t("next")} ·{" "}
      {rule.nextRunAt
        ? formatDateTime(rule.nextRunAt, { locale, timezone: rule.timezone })
        : t("paused")}
    </span>
  );
}

export function RuleCard({
  rule,
  selected,
  onSelect,
  onToggle,
  pending,
}: {
  rule: Automation;
  selected: boolean;
  onSelect: () => void;
  onToggle: () => void;
  pending: boolean;
}) {
  const t = useTranslations("agent.automations");
  const runs = useTranslations("agent.runs");
  const date = useAdminDateTime();
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_AUTOMATION_UPDATE);
  const last = rule.lastRun;
  return (
    <div
      className={cn(
        "relative px-3.5 py-3 transition-colors before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:transition-colors focus-within:bg-muted/60",
        selected
          ? "bg-background shadow-2xs before:bg-primary"
          : "before:bg-transparent hover:bg-background/60",
      )}
    >
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={selected}
            onClick={onSelect}
            className="h-auto min-w-0 shrink justify-start p-0 text-start text-sm font-medium after:absolute after:inset-0 hover:bg-transparent"
          >
            <span className="truncate">{rule.name}</span>
          </Button>
          <Switch
            className="relative z-10 shrink-0"
            aria-label={t("toggle", { name: rule.name })}
            checked={rule.status === "enabled"}
            onCheckedChange={onToggle}
            disabled={!canUpdate || pending}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge variant="secondary" className="h-5 max-w-36 truncate px-1.5 text-[11px]">
            {rule.agentName}
          </Badge>
          <span aria-hidden>·</span>
          <Schedule rule={rule} />
        </div>
        {rule.description && (
          <p className="line-clamp-1 text-xs text-muted-foreground/90">{rule.description}</p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-1 text-[11px] text-muted-foreground">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                last ? statusDot[last.status] : "bg-muted-foreground/45",
              )}
            />
            <span className="truncate">
              {last
                ? `${runs(getAgentRunStatusLabelKey(last.status))} · ${date(last.startedAt)}`
                : t("noHistory")}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

export function RuleDetail({
  rule,
  onAction,
  onEdit,
  canEdit,
}: {
  rule: Automation;
  onAction: (action: RuleAction) => void;
  onEdit: () => void;
  canEdit: boolean;
}) {
  const t = useTranslations("agent.automations");
  const channels = (["notice", "email"] as const)
    .filter((key) => rule.delivery[key]?.enabled)
    .map((key) => t(key));
  const test = () => onAction({ kind: "test", rule });
  return (
    <section className="flex min-w-0 flex-col bg-card">
      <div className="space-y-3.5 border-b bg-muted/15 px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-tight wrap-anywhere">{rule.name}</h2>
              <Badge variant="secondary">{rule.agentName}</Badge>
              <DictBadge variant={rule.status === "enabled" ? "success" : "secondary"}>
                {t(rule.status)}
              </DictBadge>
            </div>
            {rule.description && (
              <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                {rule.description}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Can permission={PERMISSIONS.AGENT_AUTOMATION_RUN}>
              <Button size="sm" onClick={() => onAction({ kind: "run", rule })}>
                <HugeiconsIcon aria-hidden icon={PlayIcon} />
                {t("run")}
              </Button>
              <Button size="sm" variant="outline" onClick={test}>
                {t("test")}
              </Button>
            </Can>
            <Can permission={PERMISSIONS.AGENT_AUTOMATION_UPDATE}>
              <Button size="sm" variant="outline" disabled={!canEdit} onClick={onEdit}>
                <HugeiconsIcon aria-hidden icon={PencilEdit02Icon} />
                {t("edit")}
              </Button>
            </Can>
            <Can permission={PERMISSIONS.AGENT_AUTOMATION_DELETE}>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t("moreActions")}
                      className="text-muted-foreground"
                    />
                  }
                >
                  <HugeiconsIcon aria-hidden icon={MoreHorizontalIcon} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => onAction({ kind: "delete", rule })}
                  >
                    <HugeiconsIcon aria-hidden icon={Delete02Icon} />
                    {t("delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </Can>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-1.5">
            <HugeiconsIcon aria-hidden icon={Clock01Icon} className="size-3.5" />
            <span className="font-medium text-foreground">
              <Schedule rule={rule} />
            </span>
            <span className="font-mono text-[11px]">({rule.timezone})</span>
          </div>
          <NextRun rule={rule} />
          <span>
            {t("delivery")} ·{" "}
            <span className="text-foreground">{channels.join(" / ") || t("none")}</span>
          </span>
        </div>
        <Collapsible className="rounded-lg border border-border/70 bg-background/80">
          <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-xs">
            <span className="shrink-0 font-medium text-foreground">{t("prompt")}</span>
            <span aria-hidden className="truncate text-muted-foreground group-aria-expanded:hidden">
              {rule.prompt}
            </span>
            <HugeiconsIcon
              aria-hidden
              icon={ArrowDown01Icon}
              className="ms-auto size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="border-t px-3 py-2.5 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground">
              {rule.prompt}
            </p>
          </CollapsibleContent>
        </Collapsible>
      </div>
      <div className="flex-1 px-5 py-5 sm:px-6">
        <AutomationHistory id={rule.id} onTest={test} />
      </div>
    </section>
  );
}
