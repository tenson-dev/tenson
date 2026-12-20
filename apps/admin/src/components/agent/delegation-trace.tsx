import type { ApiComponents } from "@tenson/api-client";
import { delegationMetadata } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../lib/format";
import { formatAgentRunDuration } from "./run-duration";

export function readDelegations(value: unknown) {
  return delegationMetadata.safeParse(value).data?.delegations;
}
export function DelegationToolTrace({ part }: { part: { resultMetadata?: unknown } }) {
  const entries = readDelegations(part.resultMetadata);
  return entries?.length ? <DelegationList entries={entries} /> : null;
}
type Entries = NonNullable<ApiComponents["schemas"]["AgentRunDetail"]["delegations"]>;
export function DelegationList({ entries }: { entries: Entries }) {
  const t = useTranslations("agent.delegation");
  const { formatNumber } = useAdminFormat();
  return (
    <section className="space-y-2 text-sm">
      <h3 className="font-medium">{t("title")}</h3>
      <ol className="divide-y rounded-lg border px-3">
        {entries.map((entry, index) => (
          <li key={index} className="flex flex-wrap items-center gap-2 py-2">
            <span className="min-w-0 flex-1 wrap-anywhere">
              {entry.depth > 1 && (
                <span className="text-muted-foreground">{entry.parentSlug} → </span>
              )}
              {entry.name ?? t("hidden")}
              {entry.slug && entry.name !== entry.slug && (
                <code className="ms-1 text-xs text-muted-foreground">{entry.slug}</code>
              )}
            </span>
            <DictBadge
              variant={
                entry.status === "completed"
                  ? "success"
                  : entry.status === "blocked"
                    ? "warning"
                    : "destructive"
              }
            >
              {t(entry.status)}
            </DictBadge>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatAgentRunDuration(entry.durationMs, formatNumber, "")}
            </span>
            {entry.reason && (
              <span className="w-full text-xs text-muted-foreground">{t(entry.reason)}</span>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
