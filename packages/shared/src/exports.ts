export const EXPORT_JOB_STATUSES = {
  PENDING: "pending",
  PROCESSING: "processing",
  COMPLETED: "completed",
  FAILED: "failed",
  EXPIRED: "expired",
} as const;

export const EXPORT_JOB_STATUS_VALUES = [
  EXPORT_JOB_STATUSES.PENDING,
  EXPORT_JOB_STATUSES.PROCESSING,
  EXPORT_JOB_STATUSES.COMPLETED,
  EXPORT_JOB_STATUSES.FAILED,
  EXPORT_JOB_STATUSES.EXPIRED,
] as const;

export type ExportJobStatus = (typeof EXPORT_JOB_STATUS_VALUES)[number];

export const EXPORT_BIZ_TYPES = {
  USERS: "users",
} as const;

export const EXPORT_BIZ_TYPE_VALUES = [EXPORT_BIZ_TYPES.USERS] as const;

export type ExportBizType = (typeof EXPORT_BIZ_TYPE_VALUES)[number];

export const EXPORT_RETENTION_CONFIG_KEY = "sys.export.retentionDays" as const;
export const DEFAULT_EXPORT_RETENTION_DAYS = 7;
