-- The table rename preserves User IDs and every existing foreign key.
ALTER TABLE "user" RENAME TO "sys_users";--> statement-breakpoint
ALTER TABLE "sys_users" ALTER COLUMN "username" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_users" ADD COLUMN "password_hash" text;--> statement-breakpoint
-- The hash was generated from a discarded random password. Existing Users set a new password through password reset.
UPDATE "sys_users" SET
	"password_hash" = '$argon2id$v=19$m=19456,t=2,p=1$2puiIio1QxCCbNQVNqGz9Q$Ip+Scx4Qkwo/E3qFE8RtwCeP57KNNev0DPmxr3Kqgs8',
	"banned" = COALESCE("banned", false);
--> statement-breakpoint
ALTER TABLE "sys_users"
	ALTER COLUMN "password_hash" SET NOT NULL,
	ALTER COLUMN "banned" SET NOT NULL,
	DROP COLUMN "email_verified",
	DROP COLUMN "image",
	DROP COLUMN "display_username",
	DROP COLUMN "role",
	DROP COLUMN "ban_expires";
--> statement-breakpoint
ALTER TABLE "sys_users" RENAME CONSTRAINT "user_pkey" TO "sys_users_pkey";--> statement-breakpoint
ALTER TABLE "sys_users" RENAME CONSTRAINT "user_email_unique" TO "sys_users_email_unique";--> statement-breakpoint
ALTER TABLE "sys_users" RENAME CONSTRAINT "user_username_unique" TO "sys_users_username_unique";--> statement-breakpoint
ALTER TABLE "sys_users" RENAME CONSTRAINT "user_dept_id_sys_departments_id_fk" TO "sys_users_dept_id_sys_departments_id_fk";--> statement-breakpoint
ALTER TABLE "sys_users" RENAME CONSTRAINT "user_created_by_user_id_fk" TO "sys_users_created_by_sys_users_id_fk";--> statement-breakpoint
ALTER INDEX "user_dept_id_idx" RENAME TO "sys_users_dept_id_idx";--> statement-breakpoint
ALTER INDEX "user_created_by_idx" RENAME TO "sys_users_created_by_idx";--> statement-breakpoint
ALTER INDEX "user_phone_hash_idx" RENAME TO "sys_users_phone_hash_idx";--> statement-breakpoint
ALTER TABLE "sys_audit_logs" RENAME CONSTRAINT "sys_audit_logs_user_id_user_id_fk" TO "sys_audit_logs_user_id_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_audit_logs" RENAME CONSTRAINT "sys_audit_logs_impersonated_by_user_id_fk" TO "sys_audit_logs_impersonated_by_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_configs" RENAME CONSTRAINT "sys_configs_updated_by_user_id_fk" TO "sys_configs_updated_by_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_export_jobs" RENAME CONSTRAINT "sys_export_jobs_created_by_user_id_fk" TO "sys_export_jobs_created_by_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_files" RENAME CONSTRAINT "sys_files_created_by_user_id_fk" TO "sys_files_created_by_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_jobs" RENAME CONSTRAINT "sys_jobs_created_by_user_id_fk" TO "sys_jobs_created_by_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_login_logs" RENAME CONSTRAINT "sys_login_logs_user_id_user_id_fk" TO "sys_login_logs_user_id_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_notice_reads" RENAME CONSTRAINT "sys_notice_reads_user_id_user_id_fk" TO "sys_notice_reads_user_id_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_notices" RENAME CONSTRAINT "sys_notices_created_by_user_id_fk" TO "sys_notices_created_by_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "sys_user_roles" RENAME CONSTRAINT "sys_user_roles_user_id_user_id_fk" TO "sys_user_roles_user_id_sys_users_id_fk";--> statement-breakpoint
ALTER TABLE "session" RENAME TO "sys_sessions";--> statement-breakpoint
-- Expire all legacy Session credentials before repurposing the token column for digests.
TRUNCATE TABLE "sys_sessions";--> statement-breakpoint
ALTER TABLE "sys_sessions" RENAME COLUMN "token" TO "token_hash";--> statement-breakpoint
ALTER TABLE "sys_sessions" RENAME CONSTRAINT "session_pkey" TO "sys_sessions_pkey";--> statement-breakpoint
ALTER TABLE "sys_sessions" RENAME CONSTRAINT "session_token_unique" TO "sys_sessions_token_hash_unique";--> statement-breakpoint
ALTER TABLE "sys_sessions" RENAME CONSTRAINT "session_user_id_user_id_fk" TO "sys_sessions_user_id_sys_users_id_fk";--> statement-breakpoint
ALTER INDEX "session_user_id_idx" RENAME TO "sys_sessions_user_id_idx";--> statement-breakpoint
ALTER INDEX "session_impersonated_by_idx" RENAME TO "sys_sessions_impersonated_by_idx";--> statement-breakpoint
ALTER TABLE "sys_sessions" ADD COLUMN "impersonator_session_id" text;--> statement-breakpoint
ALTER TABLE "sys_sessions" ADD CONSTRAINT "sys_sessions_impersonated_by_sys_users_id_fk" FOREIGN KEY ("impersonated_by") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_sessions" ADD CONSTRAINT "sys_sessions_impersonator_session_id_sys_sessions_id_fk" FOREIGN KEY ("impersonator_session_id") REFERENCES "public"."sys_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_sessions_impersonator_session_id_idx" ON "sys_sessions" USING btree ("impersonator_session_id") WHERE "sys_sessions"."impersonator_session_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "sys_sessions_expires_at_idx" ON "sys_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE TABLE "sys_password_reset_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_password_reset_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "sys_password_reset_tokens_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX "sys_password_reset_tokens_user_id_idx" ON "sys_password_reset_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sys_password_reset_tokens_expires_at_idx" ON "sys_password_reset_tokens" USING btree ("expires_at");--> statement-breakpoint
DROP TABLE "account";--> statement-breakpoint
DROP TABLE "verification";
