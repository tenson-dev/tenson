import { Link } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { useTranslations } from "use-intl";

import { useAuthz, useHasPermission } from "../../../lib/auth/authz";
import type { AgentRunItem } from "../runs/run-types";

export function deliveryVariant(status: AgentRunItem["deliveryResults"][number]["status"]) {
  switch (status) {
    case "sent":
      return "success" as const;
    case "failed":
      return "destructive" as const;
    case "skipped":
      return "secondary" as const;
  }
}

export function AutomationSource({
  run,
  detail = false,
  showName = true,
}: {
  run: AgentRunItem;
  detail?: boolean;
  showName?: boolean;
}) {
  const t = useTranslations("agent.automations");
  const owner = useAuthz()?.userId === run.userId;
  const canView = useHasPermission(PERMISSIONS.AGENT_AUTOMATION_LIST);
  if (!run.triggerType) return <>—</>;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {showName &&
          (run.automationId && owner && canView ? (
            <Link
              className="max-w-56 truncate font-medium hover:underline"
              to="/agent/automations"
              search={{ automationId: run.automationId }}
            >
              {run.automationName}
            </Link>
          ) : (
            <span className="font-medium">{run.automationName}</span>
          ))}
        <DictBadge variant={run.skipDelivery ? "info" : "secondary"}>
          {t(run.skipDelivery ? "test" : run.triggerType)}
        </DictBadge>
      </div>
      {run.deliveryResults.length > 0 && (
        <ul aria-label={t("delivery")} className="flex flex-wrap gap-1.5 text-xs">
          {run.deliveryResults.map((item) => (
            <li
              key={item.channel}
              className={detail && item.error ? "w-full space-y-1" : undefined}
            >
              <DictBadge variant={deliveryVariant(item.status)}>
                {t(item.channel)} · {t(item.status)}
              </DictBadge>
              {detail && item.error && <p className="text-[11px] text-destructive">{item.error}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
