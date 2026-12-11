import { CircleAlert, FlaskConical, RefreshCw, Sparkles } from "lucide-react";

import { useSite } from "@/i18n/site";
import type { DocStatus } from "@/lib/docs";

const icons = { new: Sparkles, updated: RefreshCw, beta: FlaskConical, deprecated: CircleAlert };
export function DocStatusBadge({ status }: { status: DocStatus }) {
  const Icon = icons[status];
  const { t } = useSite();
  return (
    <span className="doc-status" data-status={status}>
      <Icon className="size-3" aria-hidden />
      {t[status]}
    </span>
  );
}
