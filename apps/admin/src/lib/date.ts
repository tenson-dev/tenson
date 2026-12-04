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
