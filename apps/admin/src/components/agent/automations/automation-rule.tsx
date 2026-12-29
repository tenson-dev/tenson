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
import { createDataTableLabels } from "@tenson/ui/blocks/data-table";
import { Badge } from "@tenson/ui/components/badge";
import { Button, buttonVariants } from "@tenson/ui/components/button";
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
import { Popover, PopoverTrigger, PopoverContent } from "@tenson/ui/components/popover";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  Sheet,
  SheetBody,
  SheetHeader,
  SheetDescription,
  SheetContent,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Switch } from "@tenson/ui/components/switch";
import { cn } from "@tenson/ui/lib/utils";
import { useLocale, useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { formatDateTime } from "../../../lib/i18n/date";
import { Can } from "../../auth/can";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { getAgentRunStatusLabelKey } from "../runs/run-detail-sheet";
import { AutomationHistory, statusDot } from "./automation-history";
import { Schedule, type Automation } from "./automation-schedule";

export type RuleAction = { kind: "run" | "test" | "delete"; rule: Automation };

function NextRun({ rule, className }: { rule: Automation; className?: string }) {
  const t = useTranslations("agent.automations");
  const locale = useLocale();
  return (
    <span className={cn("tabular-nums", className)}>
      {t("next")} ·{" "}
      {rule.nextRunAt
        ? formatDateTime(rule.nextRunAt, { locale, timezone: rule.timezone })
        : t(
            rule.triggerType === "once" &&
              rule.lastTriggeredAt &&
              rule.runAt &&
              Date.parse(rule.lastTriggeredAt) >= Date.parse(rule.runAt)
              ? "ended"
              : "paused",
          )}
    </span>
  );
}

const ruleLabel = (rule: Automation) => `${rule.name} (#${rule.id})`;

type RuleActions = {
  rule: Automation;
  pending: boolean;
  onEdit: () => void;
  onAction: (action: RuleAction) => void;
  onToggle: () => void;
};
function Toggle({ rule, pending, onToggle }: Pick<RuleActions, "rule" | "pending" | "onToggle">) {
  const t = useTranslations("agent.automations");
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_AUTOMATION_UPDATE);
  return (
    <Switch
      className="relative z-10 shrink-0"
      aria-label={t("toggle", { name: ruleLabel(rule) })}
      checked={rule.status === "enabled"}
      onCheckedChange={onToggle}
      disabled={!canUpdate || pending}
    />
  );
}
export function RuleCard({
  rule,
  pending,
  onToggle,
  onSelect,
  onEdit,
  onAction,
}: RuleActions & { onSelect: () => void }) {
  const t = useTranslations("agent.automations");
  const runs = useTranslations("agent.runs");
  const { rowAction } = createDataTableLabels(useLocale());
  const last = rule.lastRun;
  return (
    <article className="group relative flex h-full min-w-0 flex-col gap-3.5 rounded-xl border bg-card p-4 shadow-2xs transition-colors focus-within:border-primary hover:border-primary/40">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="shrink-0 rounded-lg bg-primary/10 p-2 text-primary">
          <HugeiconsIcon aria-hidden icon={Clock01Icon} className="size-4" />
        </span>
        {/* 按下时即使平移量为零也会改变 ::after 的定位容器，整卡热区必须保持相对 article 定位。 */}
        <Button
          size={null}
          variant={null}
          type="button"
          aria-label={rowAction(t("view"), ruleLabel(rule))}
          onClick={onSelect}
          className="block min-w-0 flex-1 cursor-pointer truncate rounded-none border-0 text-start text-sm font-semibold transition-none after:absolute after:inset-0 after:rounded-xl focus-visible:[box-shadow:none]! focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring active:not-aria-[haspopup]:translate-none"
        >
          {rule.name}
        </Button>
        <div className="relative z-10 flex shrink-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0">
          {(
            [
              [PERMISSIONS.AGENT_AUTOMATION_RUN, "run", PlayIcon],
              [PERMISSIONS.AGENT_AUTOMATION_UPDATE, "edit", PencilEdit02Icon],
              [PERMISSIONS.AGENT_AUTOMATION_DELETE, "delete", Delete02Icon],
            ] as const
          ).map(([permission, kind, icon]) => (
            <Can key={kind} permission={permission}>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={rowAction(t(kind), ruleLabel(rule))}
                title={t(kind)}
                onClick={() => (kind === "edit" ? onEdit() : onAction({ kind, rule }))}
              >
                <HugeiconsIcon icon={icon} aria-hidden />
              </Button>
            </Can>
          ))}
        </div>
      </div>
      <div className="space-y-2 text-sm">
        <div className="text-foreground/90">
          <Schedule rule={rule} />
        </div>
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <Badge variant="secondary" className="max-w-full">
            <span className="truncate">{rule.agentName}</span>
          </Badge>
          <Badge variant="outline">{t(rule.accessLevel)}</Badge>
        </div>
      </div>
      {rule.pausedReason && (
        <p className="rounded-lg bg-amber-500/10 p-2 text-xs wrap-anywhere text-amber-800 dark:text-amber-300">
          {rule.pausedReason}
        </p>
      )}
      <div className="mt-auto flex items-end justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
        <div className="grid min-w-0 gap-1.5 wrap-anywhere">
          <NextRun rule={rule} />
          <span className="flex items-center gap-1.5">
            <span
              className={cn(
                "size-1.5 rounded-full",
                last ? statusDot[last.status] : "bg-muted-foreground/40",
              )}
            />
            {last ? runs(getAgentRunStatusLabelKey(last.status)) : t("noHistory")}
          </span>
        </div>
        <Toggle rule={rule} pending={pending} onToggle={onToggle} />
      </div>
    </article>
  );
}
function Grants({ id }: { id: number }) {
  const t = useTranslations("agent.automations");
  const { rowAction } = createDataTableLabels(useLocale());
  const action = useApiAction();
  const params = { path: { id } };
  const query = $api.useQuery(
    "get",
    "/api/agent/automations/{id}/grants",
    { params },
    { refetchInterval: 15000 },
  );
  const count = query.data?.candidates.length ?? 0;
  const config = {
    invalidateKeys: INVALIDATE_SCOPES.agentAutomations,
    fallbackError: t("failedAction"),
  };
  return (
    <Popover>
      <PopoverTrigger
        aria-label={count ? `${t("grants")} ${count}` : t("grants")}
        className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
      >
        {t("grants")}
        {count > 0 && (
          <span className="rounded-full bg-destructive px-1.5 text-xs text-white">{count}</span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[90vw] space-y-3 p-4">
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">{t("grants")}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{t("grantHint")}</p>
        </div>
        {query.isError && (
          <QueryErrorAlert message={t("loadError")} onRetry={() => void query.refetch()} />
        )}
        <ScrollArea className="max-h-[46dvh]">
          <div className="space-y-2 pe-1">
            {query.data && !query.data.grants.length && !count && (
              <p className="rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
                {t("noGrants")}
              </p>
            )}
            {query.data &&
              [...query.data.grants, ...query.data.candidates].map((item) => (
                <div
                  key={item.toolName}
                  className="flex items-center justify-between gap-2 border-t pt-2 text-sm"
                >
                  <span className="min-w-0 wrap-anywhere">
                    {item.toolName}
                    <span className="block text-xs text-muted-foreground">{t(item.riskLevel)}</span>
                  </span>
                  <Can permission={PERMISSIONS.AGENT_AUTOMATION_UPDATE}>
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={rowAction(t("id" in item ? "revoke" : "grant"), item.toolName)}
                      data-agent-confirm={t(
                        "id" in item ? "revokeConsequence" : "grantConsequence",
                        { tool: item.toolName },
                      )}
                      disabled={action.pending}
                      onClick={() => {
                        if ("id" in item && typeof item.id === "number") {
                          const grantId = item.id;
                          void action.run(
                            (api) =>
                              api.DELETE("/api/agent/automations/{id}/grants/{grantId}", {
                                params: { path: { id, grantId } },
                              }),
                            config,
                          );
                        } else
                          void action.run(
                            (api) =>
                              api.POST("/api/agent/automations/{id}/grants", {
                                params,
                                body: { toolName: item.toolName },
                              }),
                            config,
                          );
                      }}
                    >
                      {t("id" in item ? "revoke" : "grant")}
                    </Button>
                  </Can>
                </div>
              ))}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
export function AutomationDetailSheet({
  rule,
  onAction,
  onEdit,
  canEdit,
  onClose,
  onToggle,
  pending,
  runId,
}: RuleActions & { canEdit: boolean; onClose: () => void; runId?: string }) {
  const t = useTranslations("agent.automations");
  const channels = (["notice", "email"] as const)
    .filter((key) => rule.delivery[key]?.enabled)
    .map((key) => t(key));
  const test = () => onAction({ kind: "test", rule });
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        className="data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        <SheetHeader>
          <div className="flex items-center justify-between gap-3">
            <SheetTitle className="min-w-0 wrap-anywhere">{rule.name}</SheetTitle>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-muted-foreground">{t(rule.status)}</span>
              <Toggle rule={rule} pending={pending} onToggle={onToggle} />
            </div>
          </div>
          <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              <Schedule rule={rule} /> · {rule.timezone}
            </span>
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="min-w-0 space-y-5 overflow-x-hidden">
          {rule.pausedReason && (
            <p
              role="alert"
              className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300"
            >
              {rule.pausedReason}
            </p>
          )}
          <div className="space-y-3.5 border-b pb-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Badge variant="secondary" className="max-w-full">
                  <span className="truncate">{rule.agentName}</span>
                </Badge>
                <Badge variant="outline">{t(rule.accessLevel)}</Badge>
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
                <Grants id={rule.id} />
                <Can permission={PERMISSIONS.AGENT_AUTOMATION_DELETE}>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={t("moreActions")}
                      className={cn(
                        buttonVariants({ size: "icon-sm", variant: "ghost" }),
                        "text-muted-foreground",
                      )}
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
            {rule.description && (
              <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                {rule.description}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
              <NextRun rule={rule} />
              <span>
                {t("delivery")} ·{" "}
                <span className="text-foreground">{channels.join(" / ") || t("none")}</span>
              </span>
            </div>
            <Collapsible className="rounded-lg border border-border/70 bg-background/80">
              <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-xs">
                <span className="shrink-0 font-medium text-foreground">{t("prompt")}</span>
                <span
                  aria-hidden
                  className="truncate text-muted-foreground group-aria-expanded:hidden"
                >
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
          <div className="min-w-0">
            <AutomationHistory runId={runId} id={rule.id} onTest={test} />
          </div>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
