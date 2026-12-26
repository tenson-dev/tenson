import type { useAdminFormat } from "../../../lib/i18n/format";

export function formatAgentRunDuration(
  durationMs: number | null,
  formatNumber: ReturnType<typeof useAdminFormat>["formatNumber"],
  inProgressLabel: string,
): string {
  if (durationMs === null) return inProgressLabel;
  if (durationMs < 1_000) {
    return formatNumber(durationMs, { style: "unit", unit: "millisecond" });
  }
  return formatNumber(Number((durationMs / 1_000).toFixed(2)), {
    style: "unit",
    unit: "second",
  });
}
