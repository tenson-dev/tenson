-- Non-transactional migration: builds additive and partial unique indexes without blocking writes.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sys_users_active_username_uidx" ON "sys_users" USING btree (lower("username")) WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sys_users_active_email_uidx" ON "sys_users" USING btree (lower("email")) WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_users_deleted_at_idx" ON "sys_users" USING btree ("deleted_at") WHERE "deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sys_departments_path_uidx" ON "sys_departments" USING btree ("path");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_sessions_user_id_expires_at_idx" ON "sys_sessions" USING btree ("user_id", "expires_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_attachments_linked_by_idx" ON "sys_attachments" USING btree ("linked_by");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "example_attachment_records_dept_id_idx" ON "example_attachment_records" USING btree ("dept_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "example_attachment_records_created_by_idx" ON "example_attachment_records" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_audit_logs_user_id_created_at_idx" ON "sys_audit_logs" USING btree ("user_id", "created_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_audit_logs_action_created_at_idx" ON "sys_audit_logs" USING btree ("action", "created_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_audit_logs_session_id_idx" ON "sys_audit_logs" USING btree ("session_id") WHERE "session_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_logs_username_created_at_idx" ON "sys_login_logs" USING btree ("username", "created_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_logs_user_id_created_at_idx" ON "sys_login_logs" USING btree ("user_id", "created_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_configs_updated_by_idx" ON "sys_configs" USING btree ("updated_by");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_export_jobs_biz_type_idx" ON "sys_export_jobs" USING btree ("biz_type");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_export_jobs_file_id_idx" ON "sys_export_jobs" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_jobs_created_by_idx" ON "sys_jobs" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_notices_published_by_idx" ON "sys_notices" USING btree ("published_by");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_notices_revoked_by_idx" ON "sys_notices" USING btree ("revoked_by");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_notices_created_by_idx" ON "sys_notices" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_notices_updated_at_idx" ON "sys_notices" USING btree ("updated_at");
