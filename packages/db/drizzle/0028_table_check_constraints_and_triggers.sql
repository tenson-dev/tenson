-- drizzle-migration: per-statement
-- Adds CHECK constraints with NOT VALID (short metadata lock) followed by non-blocking VALIDATE CONSTRAINT,
-- and installs updated_at triggers per table without ever holding cross-table AccessExclusiveLocks.
DO $$ BEGIN
  ALTER TABLE "sys_departments" ADD CONSTRAINT "sys_departments_status_chk" CHECK ("status" IN ('active', 'disabled')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_departments" VALIDATE CONSTRAINT "sys_departments_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_roles" ADD CONSTRAINT "sys_roles_status_chk" CHECK ("status" IN ('active', 'disabled')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_roles" VALIDATE CONSTRAINT "sys_roles_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_dict_types" ADD CONSTRAINT "sys_dict_types_status_chk" CHECK ("status" IN ('active', 'disabled')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_dict_types" VALIDATE CONSTRAINT "sys_dict_types_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_dict_data" ADD CONSTRAINT "sys_dict_data_status_chk" CHECK ("status" IN ('active', 'disabled')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_dict_data" VALIDATE CONSTRAINT "sys_dict_data_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_dict_data" ADD CONSTRAINT "sys_dict_data_tag_variant_chk" CHECK ("tag_variant" IN ('default', 'secondary', 'success', 'warning', 'destructive', 'info')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_dict_data" VALIDATE CONSTRAINT "sys_dict_data_tag_variant_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_notices" ADD CONSTRAINT "sys_notices_notice_type_chk" CHECK ("notice_type" IN ('notice', 'announcement')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_notices" VALIDATE CONSTRAINT "sys_notices_notice_type_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_notices" ADD CONSTRAINT "sys_notices_status_chk" CHECK ("status" IN ('draft', 'published', 'revoked')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_notices" VALIDATE CONSTRAINT "sys_notices_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_jobs" ADD CONSTRAINT "sys_jobs_status_chk" CHECK ("status" IN ('enabled', 'paused')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_jobs" VALIDATE CONSTRAINT "sys_jobs_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_job_logs" ADD CONSTRAINT "sys_job_logs_trigger_type_chk" CHECK ("trigger_type" IN ('SCHEDULED', 'MANUAL')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_job_logs" VALIDATE CONSTRAINT "sys_job_logs_trigger_type_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_job_logs" ADD CONSTRAINT "sys_job_logs_status_chk" CHECK ("status" IN ('pending', 'running', 'success', 'failed')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_job_logs" VALIDATE CONSTRAINT "sys_job_logs_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_biz_type_chk" CHECK ("biz_type" IN ('general_attachment', 'standalone', 'user_avatar', 'export_artifact', 'import_error_report')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_files" VALIDATE CONSTRAINT "sys_files_biz_type_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_status_chk" CHECK ("status" IN ('pending', 'ready', 'cleaned')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_files" VALIDATE CONSTRAINT "sys_files_status_chk";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sys_export_biz_types" (
	"code" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_export_biz_types" ADD CONSTRAINT "sys_export_biz_types_code_chk" CHECK (char_length(btrim("code")) > 0) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_export_biz_types" VALIDATE CONSTRAINT "sys_export_biz_types_code_chk";--> statement-breakpoint
INSERT INTO "sys_export_biz_types" ("code") VALUES ('users') ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_export_jobs" ADD CONSTRAINT "sys_export_jobs_biz_type_sys_export_biz_types_code_fk" FOREIGN KEY ("biz_type") REFERENCES "public"."sys_export_biz_types"("code") ON DELETE restrict ON UPDATE no action NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_export_jobs" VALIDATE CONSTRAINT "sys_export_jobs_biz_type_sys_export_biz_types_code_fk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_export_jobs" ADD CONSTRAINT "sys_export_jobs_biz_type_chk" CHECK (char_length(btrim("biz_type")) > 0) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_export_jobs" VALIDATE CONSTRAINT "sys_export_jobs_biz_type_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_export_jobs" ADD CONSTRAINT "sys_export_jobs_status_chk" CHECK ("status" IN ('pending', 'processing', 'completed', 'failed', 'expired')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_export_jobs" VALIDATE CONSTRAINT "sys_export_jobs_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_login_logs" ADD CONSTRAINT "sys_login_logs_status_chk" CHECK ("status" IN ('success', 'failure')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_login_logs" VALIDATE CONSTRAINT "sys_login_logs_status_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_translations" ADD CONSTRAINT "sys_translations_non_default_locale_chk" CHECK ("locale" <> 'zh-CN') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_translations" VALIDATE CONSTRAINT "sys_translations_non_default_locale_chk";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sys_translations" ADD CONSTRAINT "sys_translations_non_empty_json_chk" CHECK ("translations" <> '{}'::jsonb) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "sys_translations" VALIDATE CONSTRAINT "sys_translations_non_empty_json_chk";--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_users_set_updated_at_trg" BEFORE UPDATE ON "sys_users" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_sessions_set_updated_at_trg" BEFORE UPDATE ON "sys_sessions" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_departments_set_updated_at_trg" BEFORE UPDATE ON "sys_departments" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_roles_set_updated_at_trg" BEFORE UPDATE ON "sys_roles" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_configs_set_updated_at_trg" BEFORE UPDATE ON "sys_configs" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_dict_types_set_updated_at_trg" BEFORE UPDATE ON "sys_dict_types" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_dict_data_set_updated_at_trg" BEFORE UPDATE ON "sys_dict_data" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_jobs_set_updated_at_trg" BEFORE UPDATE ON "sys_jobs" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_notices_set_updated_at_trg" BEFORE UPDATE ON "sys_notices" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_translations_set_updated_at_trg" BEFORE UPDATE ON "sys_translations" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_files_set_updated_at_trg" BEFORE UPDATE ON "sys_files" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.validate_inet_ip_text()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  col_name text := TG_ARGV[0];
  new_val text := to_jsonb(NEW) ->> col_name;
  old_val text := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ->> col_name ELSE NULL END;
BEGIN
  IF TG_OP = 'UPDATE' AND new_val IS NOT DISTINCT FROM old_val THEN
    RETURN NEW;
  END IF;
  IF new_val IS NOT NULL AND NOT (
    pg_input_is_valid(new_val, 'inet')
    OR (
      new_val ~ '^[^%]+%[A-Za-z0-9.:_-]+$'
      AND pg_input_is_valid(split_part(new_val, '%', 1), 'inet')
      AND family(split_part(new_val, '%', 1)::inet) = 6
    )
  ) THEN
    RAISE EXCEPTION 'invalid input syntax for type inet: "%"', new_val
      USING ERRCODE = '22P02';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_login_logs_validate_ip_trg" BEFORE INSERT OR UPDATE ON "sys_login_logs" FOR EACH ROW EXECUTE FUNCTION public.validate_inet_ip_text('ip');--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_sessions_validate_ip_trg" BEFORE INSERT OR UPDATE ON "sys_sessions" FOR EACH ROW EXECUTE FUNCTION public.validate_inet_ip_text('ip_address');--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prevent_archived_user_session()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.sys_users
    WHERE id = NEW.user_id AND deleted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'cannot issue or retain session for archived user: "%"', NEW.user_id
      USING ERRCODE = '23514';
  END IF;
  IF NEW.impersonated_by IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.sys_users
    WHERE id = NEW.impersonated_by AND deleted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'cannot issue or retain impersonation session for archived operator: "%"', NEW.impersonated_by
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_sessions_block_archived_user_trg" BEFORE INSERT OR UPDATE ON "sys_sessions" FOR EACH ROW EXECUTE FUNCTION public.prevent_archived_user_session();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prevent_archived_user_hard_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'cannot hard-delete archived user: "%"', OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_users_protect_archived_delete_trg" BEFORE DELETE ON "sys_users" FOR EACH ROW EXECUTE FUNCTION public.prevent_archived_user_hard_delete();
