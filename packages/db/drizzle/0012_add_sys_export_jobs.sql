CREATE TABLE "sys_export_jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sys_export_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"biz_type" text NOT NULL,
	"file_name" text NOT NULL,
	"query_params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"file_id" bigint,
	"error_message" text,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "sys_export_jobs" ADD CONSTRAINT "sys_export_jobs_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_export_jobs" ADD CONSTRAINT "sys_export_jobs_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_export_jobs_created_by_created_at_idx" ON "sys_export_jobs" USING btree ("created_by","created_at");--> statement-breakpoint
CREATE INDEX "sys_export_jobs_status_expires_at_idx" ON "sys_export_jobs" USING btree ("status","expires_at");