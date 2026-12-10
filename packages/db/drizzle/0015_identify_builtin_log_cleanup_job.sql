ALTER TABLE "sys_jobs" ADD COLUMN IF NOT EXISTS "builtin_key" text;--> statement-breakpoint
UPDATE "sys_jobs"
SET "builtin_key" = 'cleanup-expired-logs'
WHERE "builtin_key" IS NULL
  AND "job_group" = 'system'
  AND "handler_key" = 'cleanup-expired-logs'
  AND "name" = '清理过期日志';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sys_jobs_builtin_key_uidx" ON "sys_jobs" USING btree ("builtin_key");
