"use client";

import { Progress, ProgressLabel, ProgressValue } from "../components/progress";
import { useUiLocale } from "../lib/locale";

export function ContextMeter({
  label,
  used,
  limit,
  locale,
}: {
  label: string;
  used: number;
  limit: number;
  locale?: string;
}) {
  const resolvedLocale = useUiLocale(locale);
  const numbers = new Intl.NumberFormat(resolvedLocale);
  return (
    <Progress
      value={used}
      max={limit}
      locale={resolvedLocale}
      format={() => `${numbers.format(used)} / ${numbers.format(limit)}`}
    >
      <ProgressLabel>{label}</ProgressLabel>
      <ProgressValue />
    </Progress>
  );
}
