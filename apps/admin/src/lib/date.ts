import { TZDate } from "@date-fns/tz";
import { DEFAULT_TIMEZONE, type RegionalPreferences } from "@workspace/shared/i18n";
import { addDays, format, isValid, parse, parseISO, startOfDay } from "date-fns";
import { enUS, ja, zhCN } from "date-fns/locale";
import { useLocale, useTimeZone } from "use-intl";

const CALENDAR_DATE = "yyyy-MM-dd";
export const DATE_TIME_INPUT_PATTERN = "yyyy-MM-dd'T'HH:mm:ss";
const DATE_LOCALES = { "zh-CN": zhCN, "en-US": enUS, "ja-JP": ja };

function zonedDate(input: string | Date | null | undefined, timezone: string): TZDate | null {
  if (!input) return null;
  const date = typeof input === "string" ? parseISO(input) : input;
  return isValid(date) ? new TZDate(date.getTime(), timezone) : null;
}

export function formatDateTime(
  input: string | Date | null | undefined,
  { locale, timezone }: RegionalPreferences,
  pattern = "Ppp",
): string {
  const date = zonedDate(input, timezone);
  return date ? format(date, pattern, { locale: DATE_LOCALES[locale] }) : "-";
}

export function useAdminDateTime() {
  const locale = useLocale();
  const timezone = useTimeZone() ?? DEFAULT_TIMEZONE;
  return (input: string | Date | null | undefined, pattern?: string) =>
    formatDateTime(input, { locale, timezone }, pattern);
}

export function toLocalDateInputValue(input: string | Date | undefined, timezone: string): string {
  const date = zonedDate(input, timezone);
  return date ? format(date, CALENDAR_DATE) : "";
}

export function toLocalDayBoundaryIso(
  dateValue: string,
  edge: "start" | "end",
  timezone: string,
): string | undefined {
  const trimmed = dateValue.trim();
  const date = parse(trimmed, CALENDAR_DATE, new TZDate(2000, 0, 1, timezone));
  if (!isValid(date) || format(date, CALENDAR_DATE) !== trimmed) return undefined;

  // A calendar day can be 23 or 25 hours. The next local midnight excludes no sub-millisecond rows.
  const boundary = startOfDay(edge === "start" ? date : addDays(date, 1));
  // TZDate serializes its own offset. The API filters use UTC instants.
  return new Date(boundary.getTime()).toISOString();
}

export function parseDateTimeInput(input: string, timezone: string): string | null {
  const date = parse(input.trim(), DATE_TIME_INPUT_PATTERN, new TZDate(2000, 0, 1, timezone));
  return isValid(date) ? new Date(date.getTime()).toISOString() : null;
}
