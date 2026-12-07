import {
  EXPORT_BIZ_TYPES,
  EXPORT_JOB_STATUSES,
  type ExportBizType,
  type ExportJobStatus,
} from "@workspace/shared";
import type { DictBadgeVariant } from "@workspace/ui/components/dict-badge";
import { isValid, parseISO } from "date-fns";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const EXPORT_POLL_OPEN_INTERVAL_MS = 3_000;
export const EXPORT_POLL_CLOSED_ACTIVE_INTERVAL_MS = 10_000;

/**
 * Exhaustive display labels for every registered `ExportBizType` — compiler enforces updating
 * this map whenever a new export business type is added to `@workspace/shared`.
 */
export const EXPORT_BIZ_TYPE_LABELS: Record<ExportBizType, string> = {
  [EXPORT_BIZ_TYPES.USERS]: "用户列表",
};

export interface ExportStatusBadge {
  readonly label: string;
  readonly variant: DictBadgeVariant;
}

export function getExportStatusBadge(status: ExportJobStatus): ExportStatusBadge {
  switch (status) {
    case EXPORT_JOB_STATUSES.PENDING:
      return { label: "排队中", variant: "warning" };
    case EXPORT_JOB_STATUSES.PROCESSING:
      return { label: "生成中", variant: "info" };
    case EXPORT_JOB_STATUSES.COMPLETED:
      return { label: "已完成", variant: "success" };
    case EXPORT_JOB_STATUSES.FAILED:
      return { label: "已失败", variant: "destructive" };
    case EXPORT_JOB_STATUSES.EXPIRED:
      return { label: "已过期", variant: "secondary" };
    default:
      return { label: status, variant: "secondary" };
  }
}

export function formatExportExpiryCountdown(
  expiresAt: string | null,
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
    return "已过期";
  }
  if (remaining >= DAY_MS) {
    const days = Math.floor(remaining / DAY_MS);
    const hours = Math.floor((remaining % DAY_MS) / HOUR_MS);
    return hours > 0 ? `剩余 ${days} 天 ${hours} 小时` : `剩余 ${days} 天`;
  }
  if (remaining >= HOUR_MS) {
    const hours = Math.floor(remaining / HOUR_MS);
    const minutes = Math.floor((remaining % HOUR_MS) / MINUTE_MS);
    return minutes > 0 ? `剩余 ${hours} 小时 ${minutes} 分钟` : `剩余 ${hours} 小时`;
  }
  if (remaining >= MINUTE_MS) {
    const minutes = Math.floor(remaining / MINUTE_MS);
    return `剩余 ${minutes} 分钟`;
  }
  return "即将过期";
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
}

/**
 * Projects a raw Export Job record + wall-clock timestamp into consistent display state
 * (badge, expiry countdown, and download availability) in one pass.
 */
export function resolveExportJobViewState(
  job: {
    readonly bizType: ExportBizType;
    readonly status: ExportJobStatus;
    readonly fileId: number | null;
    readonly expiresAt: string | null;
  },
  nowMs: number = Date.now(),
): ExportJobViewState {
  const downloadable = isExportJobDownloadable(job, nowMs);
  const countdown = formatExportExpiryCountdown(job.expiresAt, nowMs);
  const expiredAfterCompletion = job.status === EXPORT_JOB_STATUSES.COMPLETED && !downloadable;
  const badge: ExportStatusBadge = expiredAfterCompletion
    ? { label: "已过期", variant: "secondary" }
    : getExportStatusBadge(job.status);

  return {
    bizTypeLabel: EXPORT_BIZ_TYPE_LABELS[job.bizType],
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
