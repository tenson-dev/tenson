import type { ApiComponents } from "@workspace/api-client";
import { useTranslations } from "use-intl";

export type QuotaItem = ApiComponents["schemas"]["QuotaItem"];
export const scopes = [
  "global",
  "dept",
  "user",
  "agent",
] as const satisfies readonly QuotaItem["scopeType"][];
export const periods = [
  "minute",
  "day",
  "month",
  "monthCost",
] as const satisfies readonly QuotaItem["period"][];
export const metrics = [
  "api.requests",
  "export.rows",
  "storage.bytes",
  "ai.requests",
  "ai.tokens",
  "eval.judge",
] as const satisfies readonly QuotaItem["metricCode"][];

export function useQuotaLabels() {
  const t = useTranslations("metering");
  const names = {
    "api.requests": t("api"),
    "export.rows": t("rows"),
    "storage.bytes": t("bytes"),
    "ai.requests": t("requests"),
    "ai.tokens": t("tokens"),
    "eval.judge": t("judge"),
  };
  const target = (row: QuotaItem) =>
    row.scopeType === "global" ? t("global") : (row.targetName ?? row.scopeId);
  return {
    names,
    target,
    periodLabel: (metric: QuotaItem["metricCode"], period: QuotaItem["period"]) =>
      t(metric === "storage.bytes" && period === "month" ? "capacity" : period),
    scopeOptions: scopes.map((value) => ({ value, label: t(value) })),
    metricOptions: metrics.map((value) => ({ value, label: names[value] })),
  };
}
