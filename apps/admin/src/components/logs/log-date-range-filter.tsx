import { DEFAULT_TIMEZONE } from "@workspace/shared/i18n";
import {
  addDays,
  DatePicker,
  type DatePickerPresetOption,
  type DatePickerValue,
  endOfMonth,
  startOfMonth,
} from "@workspace/ui/components/date-picker";
import { useMemo, useState } from "react";
import { useLocale, useTimeZone, useTranslations } from "use-intl";

import { toLocalDateInputValue, toLocalDayBoundaryIso } from "../../lib/date";

export interface LogDateRangeFilterProps {
  startAt?: string;
  endAt?: string;
  onChange: (patch: { startAt: string | undefined; endAt: string | undefined }) => void;
}

export function LogDateRangeFilter({ startAt, endAt, onChange }: LogDateRangeFilterProps) {
  const [openedAt, setOpenedAt] = useState<Date | null>(null);
  const locale = useLocale();
  const timezone = useTimeZone() ?? DEFAULT_TIMEZONE;
  const t = useTranslations("regional");

  const startDate = toLocalDateInputValue(startAt, timezone);
  const endDate = toLocalDateInputValue(endAt, timezone);
  const value: DatePickerValue = startDate && endDate ? [startDate, endDate] : null;

  const presets = useMemo<readonly DatePickerPresetOption[]>(() => {
    if (!openedAt) return [];
    const today = toLocalDateInputValue(openedAt, timezone);
    return [
      { label: t("today"), value: [today, today] },
      { label: t("recentDays", { days: 7 }), value: [addDays(today, -6), today] },
      { label: t("recentDays", { days: 30 }), value: [addDays(today, -29), today] },
      { label: t("thisMonth"), value: [startOfMonth(today), endOfMonth(today)] },
    ];
  }, [openedAt, timezone, t]);

  const handleValueChange = (next: DatePickerValue) => {
    if (Array.isArray(next)) {
      onChange({
        startAt: toLocalDayBoundaryIso(next[0], "start", timezone),
        endAt: toLocalDayBoundaryIso(next[1], "end", timezone),
      });
      return;
    }
    onChange({ startAt: undefined, endAt: undefined });
  };

  return (
    <DatePicker
      clearable
      locale={locale}
      mode="range"
      months={2}
      onOpenChange={(next) => setOpenedAt(next ? new Date() : null)}
      onValueChange={handleValueChange}
      open={openedAt !== null}
      presets={presets}
      size="sm"
      timeZone={timezone}
      value={value}
    />
  );
}
