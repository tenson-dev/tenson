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
  "ai.requests",
  "ai.tokens",
  "eval.judge",
] as const satisfies readonly QuotaItem["metricCode"][];

export function useQuotaLabels() {
  const t = useTranslations("metering");
  const names = {
    "ai.requests": t("requests"),
    "ai.tokens": t("tokens"),
    "eval.judge": t("judge"),
  };
  const target = (row: QuotaItem) =>
    row.scopeType === "global" ? t("global") : (row.targetName ?? row.scopeId);
  return {
    names,
    target,
    periodLabel: (period: QuotaItem["period"]) => t(period),
    scopeOptions: scopes.map((value) => ({ value, label: t(value) })),
    metricOptions: metrics.map((value) => ({ value, label: names[value] })),
    periodOptions: periods.map((value) => ({ value, label: t(value) })),
  };
}
