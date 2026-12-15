CREATE TABLE "sys_import_jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sys_import_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"module" text NOT NULL,
	"file_name" text NOT NULL,
	"policy" text DEFAULT 'error' NOT NULL,
	"preferences" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"phase" text,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"processed_rows" integer DEFAULT 0 NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"failed_row_count" integer DEFAULT 0 NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"inline_errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"errors_truncated" boolean DEFAULT false NOT NULL,
	"source_file_id" bigint,
	"error_report_file_id" bigint,
	"error_report_upload_failed" boolean DEFAULT false NOT NULL,
	"error_code" text,
	"error_message" text,
	"dept_id" bigint NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "sys_import_jobs_module_chk" CHECK (char_length(btrim("sys_import_jobs"."module")) > 0),
	CONSTRAINT "sys_import_jobs_policy_chk" CHECK ("sys_import_jobs"."policy" IN ('error', 'skip', 'update')),
	CONSTRAINT "sys_import_jobs_status_chk" CHECK ("sys_import_jobs"."status" IN ('pending', 'processing', 'completed', 'validation_failed', 'failed')),
	CONSTRAINT "sys_import_jobs_phase_chk" CHECK ("sys_import_jobs"."phase" IS NULL OR "sys_import_jobs"."phase" IN ('validating', 'committing'))
);
--> statement-breakpoint
ALTER TABLE "sys_files" DROP CONSTRAINT "sys_files_biz_type_chk";--> statement-breakpoint
ALTER TABLE "sys_files" DROP CONSTRAINT "sys_files_status_chk";--> statement-breakpoint
ALTER TABLE "sys_import_jobs" ADD CONSTRAINT "sys_import_jobs_source_file_id_sys_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."sys_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_import_jobs" ADD CONSTRAINT "sys_import_jobs_error_report_file_id_sys_files_id_fk" FOREIGN KEY ("error_report_file_id") REFERENCES "public"."sys_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_import_jobs" ADD CONSTRAINT "sys_import_jobs_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_import_jobs" ADD CONSTRAINT "sys_import_jobs_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_import_jobs_created_by_created_at_idx" ON "sys_import_jobs" USING btree ("created_by","created_at");--> statement-breakpoint
CREATE INDEX "sys_import_jobs_module_status_idx" ON "sys_import_jobs" USING btree ("module","status");--> statement-breakpoint
CREATE INDEX "sys_import_jobs_dept_id_idx" ON "sys_import_jobs" USING btree ("dept_id");--> statement-breakpoint
CREATE INDEX "sys_import_jobs_source_file_id_idx" ON "sys_import_jobs" USING btree ("source_file_id");--> statement-breakpoint
CREATE INDEX "sys_import_jobs_error_report_file_id_idx" ON "sys_import_jobs" USING btree ("error_report_file_id");--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_biz_type_chk" CHECK ("sys_files"."biz_type" IN ('general_attachment', 'standalone', 'user_avatar', 'export_artifact', 'import_error_report', 'import_source'));--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_status_chk" CHECK ("sys_files"."status" IN ('pending', 'pending_scan', 'quarantined', 'ready', 'pending_cleanup', 'cleaned'));