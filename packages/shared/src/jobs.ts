export const MAX_QUEUE_RETRY_BATCH = 200;

export const SCHEDULED_JOB_STATUSES = {
  ENABLED: "enabled",
  PAUSED: "paused",
} as const;

export const SCHEDULED_JOB_STATUS_VALUES = [
  SCHEDULED_JOB_STATUSES.ENABLED,
  SCHEDULED_JOB_STATUSES.PAUSED,
] as const;

export type ScheduledJobStatus = (typeof SCHEDULED_JOB_STATUS_VALUES)[number];

export const JOB_TRIGGER_TYPES = {
  SCHEDULED: "SCHEDULED",
  MANUAL: "MANUAL",
} as const;

export const JOB_TRIGGER_TYPE_VALUES = [
  JOB_TRIGGER_TYPES.SCHEDULED,
  JOB_TRIGGER_TYPES.MANUAL,
] as const;

export type JobTriggerType = (typeof JOB_TRIGGER_TYPE_VALUES)[number];

export const JOB_LOG_STATUSES = {
  PENDING: "pending",
  RUNNING: "running",
  SUCCESS: "success",
  FAILED: "failed",
} as const;

export const JOB_LOG_STATUS_VALUES = [
  JOB_LOG_STATUSES.PENDING,
  JOB_LOG_STATUSES.RUNNING,
  JOB_LOG_STATUSES.SUCCESS,
  JOB_LOG_STATUSES.FAILED,
] as const;

export type JobLogStatus = (typeof JOB_LOG_STATUS_VALUES)[number];

export const EXPORT_CLEANUP_BUILTIN_KEY = "cleanup-expired-exports" as const;

export const BUILTIN_EXPORT_CLEANUP_JOB = {
  name: "清理过期导出与临时文件",
  jobGroup: "system",
  handlerKey: EXPORT_CLEANUP_BUILTIN_KEY,
  builtinKey: EXPORT_CLEANUP_BUILTIN_KEY,
} as const;

export const BUILTIN_USAGE_ROLLUP_JOB = {
  name: "按日汇总用量",
  jobGroup: "system",
  handlerKey: "rollup-daily-usage",
} as const;

export const BUILTIN_APPROVAL_CLEANUP_JOB = {
  name: "取消过期的智能体审批",
  jobGroup: "system",
  handlerKey: "cleanup-expired-agent-approvals",
} as const;

export const BUILTIN_AUTH_RECORDS_CLEANUP_JOB = {
  name: "清理过期认证记录",
  jobGroup: "system",
  handlerKey: "cleanup-expired-auth-records",
} as const;

export const BUILTIN_AGENT_HISTORY_CLEANUP_JOB = {
  name: "清理过期智能体历史数据",
  jobGroup: "system",
  handlerKey: "cleanup-expired-agent-history",
} as const;

export const DEFAULT_JOB_GROUP = "default" as const;
export const DEFAULT_JOB_RETRY_ATTEMPTS = 3;
export const MAX_JOB_RETRY_ATTEMPTS = 10;
export const MIN_JOB_TIMEOUT_MS = 1_000;
export const MAX_JOB_TIMEOUT_MS = 3_600_000;

export interface CronPreset {
  readonly label: string;
  readonly expression: string;
  readonly description: string;
}

export const CRON_PRESETS = [
  { label: "每分钟", expression: "* * * * *", description: "每 1 分钟整点触发一次" },
  { label: "每 5 分钟", expression: "*/5 * * * *", description: "每隔 5 分钟触发一次" },
  { label: "每 15 分钟", expression: "*/15 * * * *", description: "每隔 15 分钟触发一次" },
  { label: "每小时整点", expression: "0 * * * *", description: "每小时第 0 分钟触发" },
  { label: "每日 02:00", expression: "0 2 * * *", description: "每天凌晨 2 点执行维护作业" },
  { label: "每日 03:30", expression: "30 3 * * *", description: "每天凌晨 3 点半执行清理作业" },
  { label: "每周一 04:00", expression: "0 4 * * 1", description: "每周一凌晨 4 点触发" },
  { label: "每月 1 日 00:00", expression: "0 0 1 * *", description: "每月 1 号零点触发" },
] as const satisfies readonly CronPreset[];

export type CronPresetExpression = (typeof CRON_PRESETS)[number]["expression"];
