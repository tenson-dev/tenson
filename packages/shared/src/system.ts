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

export const NOTICE_STATUSES = {
  DRAFT: "draft",
  PUBLISHED: "published",
} as const;

export const NOTICE_STATUS_VALUES = [NOTICE_STATUSES.DRAFT, NOTICE_STATUSES.PUBLISHED] as const;

export type NoticeStatus = (typeof NOTICE_STATUS_VALUES)[number];
