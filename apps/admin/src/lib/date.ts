import { endOfDay, format, isValid, parse, parseISO, startOfDay } from "date-fns";
import { zhCN } from "date-fns/locale";

const LOCAL_DATE_FORMAT = "yyyy-MM-dd";

function toValidDate(input: string | Date | null | undefined): Date | null {
  if (!input) return null;
  const date = typeof input === "string" ? parseISO(input) : input;
  return isValid(date) ? date : null;
}

export function formatDateTime(
  input: string | Date | null | undefined,
  pattern = "yyyy-MM-dd HH:mm:ss",
): string {
  const date = toValidDate(input);
  if (!date) return "-";
  return format(date, pattern, { locale: zhCN });
}

/**
 * Formats an ISO timestamp into a local `YYYY-MM-DD` date string.
 */
export function toLocalDateInputValue(iso: string | undefined): string {
  const date = toValidDate(iso);
  return date ? format(date, LOCAL_DATE_FORMAT) : "";
}

/**
 * Converts a local `YYYY-MM-DD` date string to an ISO-8601 UTC timestamp representing the
 * start (`00:00:00.000`) or end (`23:59:59.999`) of that local calendar day.
 */
export function toLocalDayBoundaryIso(
  dateValue: string,
  edge: "start" | "end",
): string | undefined {
  const trimmed = dateValue.trim();
  if (!trimmed) return undefined;

  const parsed = parse(trimmed, LOCAL_DATE_FORMAT, new Date());
  if (!isValid(parsed) || format(parsed, LOCAL_DATE_FORMAT) !== trimmed) {
    return undefined;
  }

  const boundary = edge === "start" ? startOfDay(parsed) : endOfDay(parsed);
  return boundary.toISOString();
}
