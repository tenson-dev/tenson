import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { useTranslations } from "use-intl";

import type { WebhookSubscriptionItem } from "./subscriptions";

const HEALTH_BADGE = {
  healthy: { variant: "success", labelKey: "webhooksHealthy" },
  degraded: { variant: "warning", labelKey: "webhooksDegraded" },
  unhealthy: { variant: "destructive", labelKey: "webhooksUnhealthy" },
} as const;

export function SubscriptionHealth({
  status,
}: {
  status: WebhookSubscriptionItem["healthStatus"];
}) {
  const t = useTranslations("operations");
  const badge = HEALTH_BADGE[status];
  return <DictBadge variant={badge.variant}>{t(badge.labelKey)}</DictBadge>;
}
