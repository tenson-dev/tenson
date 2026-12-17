ALTER TABLE "sys_export_jobs" ADD COLUMN "quota_reservation" jsonb;--> statement-breakpoint
ALTER TABLE "sys_files" ADD COLUMN "storage_metered" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "sys_files_storage_metered_idx" ON "sys_files" USING btree ("dept_id","created_by","size_bytes") WHERE "sys_files"."storage_metered" AND "sys_files"."status" <> 'cleaned';