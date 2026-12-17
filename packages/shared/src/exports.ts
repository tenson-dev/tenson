import { z } from "zod";

export const exportCardSchema = z.object({
  jobId: z.int().positive(),
  fileName: z.string().min(1),
  totalRows: z.int().nonnegative(),
});

export const MAX_EXPORT_SELECTED_IDS = 5_000;

/** 页面列顺序由表格视图决定。每个可导出的页面列至少对应一个工作簿列。 */
export type ExportColumnMapping = Readonly<Record<string, readonly [string, ...string[]]>>;

export const USER_EXPORT_COLUMNS = {
  username: ["username", "email"],
  name: ["name"],
  phoneMasked: ["phoneMasked"],
  deptName: ["deptName"],
  roles: ["roleNames"],
  status: ["status"],
  createdAt: ["createdAt"],
} as const satisfies ExportColumnMapping;

export const AUDIT_LOG_EXPORT_COLUMNS = {
  createdAt: ["createdAt"],
  actor: ["actorName", "actorUsername", "impersonatedByName"],
  actorType: ["actorType"],
  interruptId: ["interruptId"],
  action: ["action"],
  request: ["method", "path"],
  statusCode: ["statusCode"],
  durationMs: ["durationMs"],
  ip: ["ip"],
} as const satisfies ExportColumnMapping;

export const LOGIN_LOG_EXPORT_COLUMNS = {
  createdAt: ["createdAt"],
  username: ["username"],
  status: ["status"],
  failReason: ["failReason"],
  ip: ["ip"],
  userAgent: ["userAgent"],
} as const satisfies ExportColumnMapping;

export const EXPORT_JOB_ERROR_CODES = {
  SELECTION_CHANGED: "EXPORT_SELECTION_CHANGED",
} as const;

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
  AUDIT_LOGS: "audit_logs",
  LOGIN_LOGS: "login_logs",
} as const;

export const EXPORT_BIZ_TYPE_VALUES = [
  EXPORT_BIZ_TYPES.USERS,
  EXPORT_BIZ_TYPES.AUDIT_LOGS,
  EXPORT_BIZ_TYPES.LOGIN_LOGS,
] as const;

export type ExportBizType = (typeof EXPORT_BIZ_TYPE_VALUES)[number];
