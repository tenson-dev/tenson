import { FilterIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DEFAULT_TIMEZONE } from "@workspace/shared/i18n";
import { buttonVariants } from "@workspace/ui/components/button";
import { CalendarMonths } from "@workspace/ui/components/calendar";
import {
  addDays,
  DatePicker,
  DatePickerClear,
  DatePickerContent,
  DatePickerPreset,
  type DatePickerPresetOption,
  DatePickerTrigger,
  type DatePickerValue,
  endOfMonth,
  formatDateRange,
  startOfMonth,
} from "@workspace/ui/components/date-picker";
import { useMemo, useState } from "react";
import { useLocale, useTimeZone, useTranslations } from "use-intl";

import { toLocalDateInputValue, toLocalDayBoundaryIso } from "../../lib/date";

export interface LogDateRangeFilterProps {
  trigger?: { label: string; ariaLabel: string };
  startAt?: string;
  endAt?: string;
  endBefore?: string;
  onChange: (patch: {
    startAt: string | undefined;
    endAt: undefined;
    endBefore: string | undefined;
  }) => void;
}

export function LogDateRangeFilter({
  trigger,
  startAt,
  endAt,
  endBefore,
  onChange,
}: LogDateRangeFilterProps) {
  const [openedAt, setOpenedAt] = useState<Date | null>(null);
  const locale = useLocale();
  const timezone = useTimeZone() ?? DEFAULT_TIMEZONE;
  const t = useTranslations("regional");

  const startDate = toLocalDateInputValue(startAt, timezone);
  // The picker displays the last selected day. Only the API uses the exclusive boundary.
  const endDate = toLocalDateInputValue(
    endBefore ? new Date(Date.parse(endBefore) - 1) : endAt,
    timezone,
  );
  const value: DatePickerValue = startDate && endDate ? [startDate, endDate] : null;
  const range =
    trigger && value
      ? formatDateRange(value[0], value[1], locale, { dateStyle: "short" })
      : undefined;

  const presets = useMemo(() => {
    if (!openedAt) return [];
    const today = toLocalDateInputValue(openedAt, timezone);
    return [
      { label: t("today"), value: [today, today] },
      { label: t("recentDays", { days: 7 }), value: [addDays(today, -6), today] },
      { label: t("recentDays", { days: 30 }), value: [addDays(today, -29), today] },
      { label: t("thisMonth"), value: [startOfMonth(today), endOfMonth(today)] },
    ] satisfies DatePickerPresetOption[];
  }, [openedAt, timezone, t]);

  const handleValueChange = (next: DatePickerValue) => {
    if (Array.isArray(next)) {
      onChange({
        startAt: toLocalDayBoundaryIso(next[0], "start", timezone),
        endAt: undefined,
        endBefore: toLocalDayBoundaryIso(next[1], "end", timezone),
      });
      return;
    }
    onChange({ startAt: undefined, endAt: undefined, endBefore: undefined });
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
    >
      {trigger && (
        <>
          <div className="flex items-center gap-1">
            <DatePickerTrigger
              className={buttonVariants({
                variant: "outline",
                size: "sm",
                className: "me-0 text-foreground",
              })}
              aria-label={range ? `${trigger.ariaLabel} ${range}` : trigger.ariaLabel}
            >
              <HugeiconsIcon
                aria-hidden
                icon={FilterIcon}
                strokeWidth={2}
                className="size-3.5 text-muted-foreground"
              />
              {trigger.label}
              {range && (
                <span className="rounded-sm bg-secondary px-1.5 py-0.5 text-xs tabular-nums">
                  {range}
                </span>
              )}
            </DatePickerTrigger>
            <DatePickerClear className="size-7" />
          </div>
          <DatePickerContent aria-label={trigger.ariaLabel}>
            <CalendarMonths months={2} />
            <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-3">
              {presets.map((preset) => (
                <DatePickerPreset key={preset.label} value={preset.value}>
                  {preset.label}
                </DatePickerPreset>
              ))}
            </div>
          </DatePickerContent>
        </>
      )}
    </DatePicker>
  );
}
