CREATE TABLE "sys_jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sys_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"job_group" text DEFAULT 'default' NOT NULL,
	"handler_key" text NOT NULL,
	"cron_expression" text NOT NULL,
	"payload" jsonb,
	"status" text DEFAULT 'enabled' NOT NULL,
	"retry_attempts" integer DEFAULT 3 NOT NULL,
	"timeout_ms" integer,
	"remark" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sys_jobs" ADD CONSTRAINT "sys_jobs_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sys_jobs_group_name_uidx" ON "sys_jobs" USING btree ("job_group","name");--> statement-breakpoint
CREATE INDEX "sys_jobs_status_idx" ON "sys_jobs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "sys_jobs_handler_key_idx" ON "sys_jobs" USING btree ("handler_key");