import {
  addDays,
  DatePicker,
  type DatePickerPresetOption,
  type DatePickerValue,
  endOfMonth,
  startOfMonth,
  todayDate,
} from "@workspace/ui/components/date-picker";
import { useMemo, useState } from "react";

import { toLocalDateInputValue, toLocalDayBoundaryIso } from "../../lib/date";

export interface LogDateRangeFilterProps {
  startAt?: string;
  endAt?: string;
  onChange: (patch: { startAt: string | undefined; endAt: string | undefined }) => void;
}

export function LogDateRangeFilter({ startAt, endAt, onChange }: LogDateRangeFilterProps) {
  const [open, setOpen] = useState(false);

  const startDate = toLocalDateInputValue(startAt);
  const endDate = toLocalDateInputValue(endAt);
  const value: DatePickerValue = startDate && endDate ? [startDate, endDate] : null;

  const presets = useMemo<readonly DatePickerPresetOption[]>(() => {
    if (!open) return [];
    const today = todayDate();
    return [
      { label: "今天", value: [today, today] },
      { label: "近 7 天", value: [addDays(today, -6), today] },
      { label: "近 30 天", value: [addDays(today, -29), today] },
      { label: "本月", value: [startOfMonth(today), endOfMonth(today)] },
    ];
  }, [open]);

  const handleValueChange = (next: DatePickerValue) => {
    if (Array.isArray(next)) {
      onChange({
        startAt: toLocalDayBoundaryIso(next[0], "start"),
        endAt: toLocalDayBoundaryIso(next[1], "end"),
      });
      return;
    }
    onChange({ startAt: undefined, endAt: undefined });
  };

  return (
    <DatePicker
      clearable
      mode="range"
      months={2}
      onOpenChange={setOpen}
      onValueChange={handleValueChange}
      open={open}
      presets={presets}
      size="sm"
      value={value}
    />
  );
}
