ALTER TABLE "agent_runs" ADD COLUMN "job_log_id" bigint;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD COLUMN "recipient_user_ids" text[];--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_job_log_id_sys_job_logs_id_fk" FOREIGN KEY ("job_log_id") REFERENCES "public"."sys_job_logs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_job_log_id_unique" UNIQUE("job_log_id");