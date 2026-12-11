import { CircleAlert, FlaskConical, RefreshCw, Sparkles } from "lucide-react";

import type { DocStatus } from "@/lib/docs";

const statuses = {
  new: { label: "NEW", icon: Sparkles },
  updated: { label: "更新", icon: RefreshCw },
  beta: { label: "BETA", icon: FlaskConical },
  deprecated: { label: "废弃", icon: CircleAlert },
} satisfies Record<DocStatus, { label: string; icon: typeof Sparkles }>;

export function DocStatusBadge({ status, sidebar }: { status: DocStatus; sidebar?: boolean }) {
  const { label, icon: Icon } = statuses[status];

  return (
    <span className={sidebar ? "doc-status doc-status-sidebar" : "doc-status"} data-status={status}>
      {!sidebar && <Icon className="size-3" aria-hidden="true" />}
      {label}
    </span>
  );
}
