CREATE TABLE "sys_job_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sys_job_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"job_id" bigint NOT NULL,
	"handler_key" text NOT NULL,
	"trigger_type" text NOT NULL,
	"status" text NOT NULL,
	"duration_ms" integer,
	"result_summary" text,
	"error_stack" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "sys_job_logs" ADD CONSTRAINT "sys_job_logs_job_id_sys_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."sys_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_job_logs_job_id_started_at_idx" ON "sys_job_logs" USING btree ("job_id","started_at");--> statement-breakpoint
CREATE INDEX "sys_job_logs_status_started_at_idx" ON "sys_job_logs" USING btree ("status","started_at");