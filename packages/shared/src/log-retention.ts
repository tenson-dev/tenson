export const BUILTIN_LOG_CLEANUP_JOB = {
  name: "清理过期日志",
  jobGroup: "system",
  handlerKey: "cleanup-expired-logs",
} as const;

export function isBuiltinLogCleanupJob(job: {
  name: string;
  jobGroup: string;
  handlerKey: string;
}): boolean {
  return (
    job.name === BUILTIN_LOG_CLEANUP_JOB.name &&
    job.jobGroup === BUILTIN_LOG_CLEANUP_JOB.jobGroup &&
    job.handlerKey === BUILTIN_LOG_CLEANUP_JOB.handlerKey
  );
}

export const LOG_RETENTION_CONFIGS = {
  audit: { key: "sys.log.auditRetentionDays", defaultDays: 180 },
  login: { key: "sys.log.loginRetentionDays", defaultDays: 90 },
  job: { key: "sys.log.jobRetentionDays", defaultDays: 30 },
} as const;

export const LOG_RETENTION_DAYS_RANGE = { min: 0, max: 3_650 } as const;
export const LOG_CLEANUP_BATCH_SIZE = { min: 100, max: 20_000, defaultValue: 5_000 } as const;
export const LOG_CLEANUP_MAX_DELETE_PER_TABLE = {
  min: 1_000,
  max: 1_000_000,
  defaultValue: 100_000,
} as const;
