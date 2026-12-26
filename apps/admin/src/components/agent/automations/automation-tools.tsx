import { Link } from "@tanstack/react-router";
import type { InterruptProps, ToolProps } from "@tenson/agent/ui";
import { automationToolResultMetadataSchema, PERMISSIONS } from "@tenson/shared";
import { Confirmation } from "@tenson/ui/ai-elements/confirmation";
import { Badge } from "@tenson/ui/components/badge";
import { useTranslations } from "use-intl";

import type { copilotClient } from "../../../lib/agent/client";
import { Can } from "../../auth/can";
import { Schedule } from "./automation-schedule";

type Client = ReturnType<typeof copilotClient>;
export function AutomationApproval({
  interrupt,
}:
  | InterruptProps<Client, "createMyAutomation">
  | InterruptProps<Client, "updateMyAutomationStatus">) {
  const t = useTranslations("agent.automations");
  const chat = useTranslations("shell.copilot");
  const args = interrupt.originalArgs;
  return (
    <Confirmation
      title={t("name" in args ? "create" : "reviewStatus")}
      changes={[]}
      disabled={!interrupt.canResolve || !["pending", "error"].includes(interrupt.status)}
      submitLabel={chat("approve")}
      cancelLabel={chat("reject")}
      onSubmit={() => interrupt.resolveInterrupt(true, { payload: {} })}
      onCancel={() => interrupt.resolveInterrupt(false, { payload: {} })}
    >
      <div className="space-y-2.5 text-sm wrap-anywhere">
        {"name" in args ? (
          <>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <strong className="text-foreground">{args.name}</strong>
                <Badge variant="secondary">{args.agentSlug ?? "Copilot"}</Badge>
                <Badge variant="outline">{t(args.accessLevel ?? "confirm")}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                <Schedule
                  rule={{
                    triggerType: args.triggerType,
                    cronExpression: args.cronExpression ?? "",
                    runAt: args.runAt ?? null,
                    timezone: args.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
                  }}
                />
                {args.timezone ? ` · ${args.timezone}` : null}
              </p>
            </div>
            <p className="rounded-lg border border-border/60 bg-background/80 px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
              {args.prompt}
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                {t("delivery")} ·{" "}
                <span className="text-foreground">
                  {[args.noticeEnabled && t("notice"), args.emailEnabled && t("email")]
                    .filter(Boolean)
                    .join(" / ") || t("none")}
                </span>
              </span>
              {args.carryLastResult && <span>· {t("carry")}</span>}
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <strong>{args.automationName}</strong>
            <span className="font-mono text-xs text-muted-foreground">#{args.automationId}</span>
            <Badge variant="outline">{t(args.status)}</Badge>
          </div>
        )}
      </div>
    </Confirmation>
  );
}
export function AutomationResult({
  result,
}: {
  result: NonNullable<ToolProps<Client, "createMyAutomation">["result"]>;
}) {
  const t = useTranslations("agent.automations");
  const chat = useTranslations("shell.copilot");
  if (result.outcome === "denied") return <p>{t("declined")}</p>;
  const meta = automationToolResultMetadataSchema.safeParse(result.metadata).data;
  if (!meta) return <p>{chat("failed")}</p>;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-3 text-sm wrap-anywhere">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <strong>{meta.automationName}</strong>
        <Badge variant="secondary">{t(meta.status)}</Badge>
      </div>
      <Can permission={PERMISSIONS.AGENT_AUTOMATION_LIST}>
        <Link
          className="text-xs font-medium text-primary underline underline-offset-4"
          to="/agent/automations"
          search={{ automationId: meta.automationId }}
        >
          {t("view")}
        </Link>
      </Can>
    </div>
  );
}
