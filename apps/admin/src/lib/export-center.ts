import type { ApiComponents } from "@workspace/api-client";
import {
  EXPORT_JOB_ERROR_CODES,
  EXPORT_JOB_STATUSES,
  type ExportJobStatus,
} from "@workspace/shared";
import type { DictBadgeVariant } from "@workspace/ui/blocks/dict-badge";
import { isValid, parseISO } from "date-fns";
import type { useTranslations } from "use-intl";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const EXPORT_POLL_OPEN_INTERVAL_MS = 3_000;
export const EXPORT_POLL_CLOSED_ACTIVE_INTERVAL_MS = 10_000;

type ExportTranslator = ReturnType<typeof useTranslations<"exports">>;

const STATUS_VARIANTS = {
  [EXPORT_JOB_STATUSES.PENDING]: "warning",
  [EXPORT_JOB_STATUSES.PROCESSING]: "info",
  [EXPORT_JOB_STATUSES.COMPLETED]: "success",
  [EXPORT_JOB_STATUSES.FAILED]: "destructive",
  [EXPORT_JOB_STATUSES.EXPIRED]: "secondary",
} satisfies Record<ExportJobStatus, DictBadgeVariant>;

export interface ExportStatusBadge {
  readonly label: string;
  readonly variant: DictBadgeVariant;
}

export function getExportStatusBadge(
  status: ExportJobStatus,
  t: ExportTranslator,
): ExportStatusBadge {
  return { label: t(status), variant: STATUS_VARIANTS[status] };
}

export function formatExportExpiryCountdown(
  expiresAt: string | null,
  t: ExportTranslator,
  nowMs: number = Date.now(),
): string {
  if (!expiresAt) {
    return "-";
  }
  const expiresDate = parseISO(expiresAt);
  if (!isValid(expiresDate)) {
    return "-";
  }
  const remaining = expiresDate.getTime() - nowMs;
  if (remaining <= 0) {
    return t("expired");
  }
  if (remaining >= DAY_MS) {
    const days = Math.floor(remaining / DAY_MS);
    const hours = Math.floor((remaining % DAY_MS) / HOUR_MS);
    return hours > 0 ? t("remainingDaysHours", { days, hours }) : t("remainingDays", { days });
  }
  if (remaining >= HOUR_MS) {
    const hours = Math.floor(remaining / HOUR_MS);
    const minutes = Math.floor((remaining % HOUR_MS) / MINUTE_MS);
    return minutes > 0
      ? t("remainingHoursMinutes", { hours, minutes })
      : t("remainingHours", { hours });
  }
  if (remaining >= MINUTE_MS) {
    const minutes = Math.floor(remaining / MINUTE_MS);
    return t("remainingMinutes", { minutes });
  }
  return t("expiringSoon");
}

export function isExportJobDownloadable(
  job: {
    readonly status: ExportJobStatus;
    readonly fileId: number | null;
    readonly expiresAt: string | null;
  },
  nowMs: number = Date.now(),
): boolean {
  if (job.status !== EXPORT_JOB_STATUSES.COMPLETED || job.fileId === null) {
    return false;
  }
  if (!job.expiresAt) {
    return true;
  }
  const expiresDate = parseISO(job.expiresAt);
  return isValid(expiresDate) ? expiresDate.getTime() > nowMs : true;
}

export interface ExportJobViewState {
  readonly bizTypeLabel: string;
  readonly badge: ExportStatusBadge;
  readonly countdown: string;
  readonly downloadable: boolean;
  readonly errorMessage: string | null;
}

/**
 * Projects a raw Export Job record + wall-clock timestamp into consistent display state
 * (badge, expiry countdown, and download availability) in one pass.
 */
export function resolveExportJobViewState(
  job: Pick<
    ApiComponents["schemas"]["ExportJobItem"],
    "bizType" | "status" | "fileId" | "expiresAt" | "errorCode" | "errorMessage"
  >,
  t: ExportTranslator,
  nowMs: number = Date.now(),
): ExportJobViewState {
  const downloadable = isExportJobDownloadable(job, nowMs);
  const countdown = formatExportExpiryCountdown(job.expiresAt, t, nowMs);
  const expiredAfterCompletion = job.status === EXPORT_JOB_STATUSES.COMPLETED && !downloadable;
  const badge = getExportStatusBadge(
    expiredAfterCompletion ? EXPORT_JOB_STATUSES.EXPIRED : job.status,
    t,
  );

  return {
    bizTypeLabel: t(job.bizType),
    errorMessage:
      job.status === EXPORT_JOB_STATUSES.FAILED &&
      job.errorCode === EXPORT_JOB_ERROR_CODES.SELECTION_CHANGED
        ? t("selectionChanged")
        : job.errorMessage,
    badge,
    countdown,
    downloadable,
  };
}

/**
 * Computes the adaptive polling cadence for `HeaderExportCenter`:
 * - `3s` when the drawer is open and active jobs exist
 * - `10s` fallback when the drawer is closed while active jobs exist (so failed Export Jobs clear
 *   stale header badges without waiting for a manual drawer open)
 * - `false` once all Export Jobs reach terminal states
 */
export function resolveExportPollInterval(input: {
  readonly activeCount: number;
  readonly sheetOpen: boolean;
}): number | false {
  if (input.activeCount <= 0) {
    return false;
  }
  return input.sheetOpen ? EXPORT_POLL_OPEN_INTERVAL_MS : EXPORT_POLL_CLOSED_ACTIVE_INTERVAL_MS;
}
