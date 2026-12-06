import { format, formatDistanceToNow, isValid, parseISO } from "date-fns";
import { zhCN } from "date-fns/locale";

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

export function formatRelativeTime(input: string | Date | null | undefined): string {
  const date = toValidDate(input);
  if (!date) return "-";
  return formatDistanceToNow(date, { addSuffix: true, locale: zhCN });
}

/**
 * Formats an ISO timestamp into a local `YYYY-MM-DD` string suitable for `<input type="date">`.
 */
export function toLocalDateInputValue(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Converts a local `YYYY-MM-DD` date input value to an ISO-8601 UTC timestamp representing the
 * start (`00:00:00.000`) or end (`23:59:59.999`) of that local calendar day.
 */
export function toLocalDayBoundaryIso(
  dateValue: string,
  edge: "start" | "end",
): string | undefined {
  const match = LOCAL_DATE_PATTERN.exec(dateValue.trim());
  if (!match) return undefined;

  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);

  const localDate =
    edge === "start"
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999);

  if (
    Number.isNaN(localDate.getTime()) ||
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month - 1 ||
    localDate.getDate() !== day
  ) {
    return undefined;
  }

  return localDate.toISOString();
}
