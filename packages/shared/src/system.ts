import { z } from "zod";

import { JOB_LOG_STATUS_VALUES } from "./jobs";

export const DEPARTMENT_SORT_ORDER_MAX = 99_999;
export const DICT_ITEM_SORT_ORDER_MAX = 999_999;

export const DICT_TAG_VARIANTS = {
  DEFAULT: "default",
  SECONDARY: "secondary",
  SUCCESS: "success",
  WARNING: "warning",
  DESTRUCTIVE: "destructive",
  INFO: "info",
} as const;

export const DICT_TAG_VARIANT_VALUES = [
  DICT_TAG_VARIANTS.DEFAULT,
  DICT_TAG_VARIANTS.SECONDARY,
  DICT_TAG_VARIANTS.SUCCESS,
  DICT_TAG_VARIANTS.WARNING,
  DICT_TAG_VARIANTS.DESTRUCTIVE,
  DICT_TAG_VARIANTS.INFO,
] as const;

export type DictTagVariant = (typeof DICT_TAG_VARIANT_VALUES)[number];

export const DICT_CODES = {
  COMMON_STATUS: "sys_common_status",
  USER_STATUS: "sys_user_status",
  NOTICE_TYPE: "sys_notice_type",
  JOB_STATUS: "sys_job_status",
  LOGIN_STATUS: "sys_login_status",
} as const;

export type BuiltinDictCode = (typeof DICT_CODES)[keyof typeof DICT_CODES];

export const NOTICE_TYPES = {
  NOTICE: "notice",
  ANNOUNCEMENT: "announcement",
} as const;

export const NOTICE_TYPE_VALUES = [NOTICE_TYPES.NOTICE, NOTICE_TYPES.ANNOUNCEMENT] as const;

export type NoticeType = (typeof NOTICE_TYPE_VALUES)[number];

export const USER_STATUS_VALUES = ["active", "disabled"] as const;

export const userListNavigation = {
  name: "openUsers",
  description:
    "Open the Users list for a Department. For abnormal Users use disabled. Use a remembered Department ID if requested, otherwise ask when the ID is unknown. Never guess an ID.",
  inputSchema: z.strictObject({ deptId: z.int().positive(), status: z.enum(USER_STATUS_VALUES) }),
  outputSchema: z.strictObject({ opened: z.boolean() }),
} as const;

const BUILTIN_DICT_VALUES = {
  [DICT_CODES.COMMON_STATUS]: ["active", "disabled"],
  [DICT_CODES.USER_STATUS]: USER_STATUS_VALUES,
  [DICT_CODES.NOTICE_TYPE]: NOTICE_TYPE_VALUES,
  [DICT_CODES.JOB_STATUS]: JOB_LOG_STATUS_VALUES,
  [DICT_CODES.LOGIN_STATUS]: ["success", "failure"],
} as const satisfies Record<BuiltinDictCode, readonly string[]>;

export function getBuiltinDictValues(code: string): readonly string[] | undefined {
  return Object.hasOwn(BUILTIN_DICT_VALUES, code)
    ? BUILTIN_DICT_VALUES[code as BuiltinDictCode]
    : undefined;
}

export const NOTICE_STATUSES = {
  DRAFT: "draft",
  PUBLISHED: "published",
  REVOKED: "revoked",
} as const;

export const NOTICE_STATUS_VALUES = [
  NOTICE_STATUSES.DRAFT,
  NOTICE_STATUSES.PUBLISHED,
  NOTICE_STATUSES.REVOKED,
] as const;

export type NoticeStatus = (typeof NOTICE_STATUS_VALUES)[number];

export const MAX_NOTIFICATION_REPLAY_BATCH = 500;
export const NOTIFICATION_SEVERITIES = ["info", "warning", "error", "critical"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];
