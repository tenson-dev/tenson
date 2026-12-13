ALTER TABLE "sys_users" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_email_unique";--> statement-breakpoint
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_username_unique";--> statement-breakpoint
ALTER TABLE "sys_files" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_login_logs"
  ALTER COLUMN "ip" TYPE inet
  USING CASE WHEN "ip" IS NOT NULL AND pg_input_is_valid("ip", 'inet') THEN "ip"::inet ELSE NULL END;--> statement-breakpoint
ALTER TABLE "sys_sessions"
  ALTER COLUMN "ip_address" TYPE inet
  USING CASE WHEN "ip_address" IS NOT NULL AND pg_input_is_valid("ip_address", 'inet') THEN "ip_address"::inet ELSE NULL END;--> statement-breakpoint
ALTER TABLE "sys_departments" ADD CONSTRAINT "sys_departments_status_chk" CHECK ("status" IN ('active', 'disabled'));--> statement-breakpoint
ALTER TABLE "sys_roles" ADD CONSTRAINT "sys_roles_status_chk" CHECK ("status" IN ('active', 'disabled'));--> statement-breakpoint
ALTER TABLE "sys_dict_types" ADD CONSTRAINT "sys_dict_types_status_chk" CHECK ("status" IN ('active', 'disabled'));--> statement-breakpoint
ALTER TABLE "sys_dict_data" ADD CONSTRAINT "sys_dict_data_status_chk" CHECK ("status" IN ('active', 'disabled'));--> statement-breakpoint
ALTER TABLE "sys_dict_data" ADD CONSTRAINT "sys_dict_data_tag_variant_chk" CHECK ("tag_variant" IN ('default', 'secondary', 'success', 'warning', 'destructive', 'info'));--> statement-breakpoint
ALTER TABLE "sys_notices" ADD CONSTRAINT "sys_notices_notice_type_chk" CHECK ("notice_type" IN ('notice', 'announcement'));--> statement-breakpoint
ALTER TABLE "sys_notices" ADD CONSTRAINT "sys_notices_status_chk" CHECK ("status" IN ('draft', 'published', 'revoked'));--> statement-breakpoint
ALTER TABLE "sys_jobs" ADD CONSTRAINT "sys_jobs_status_chk" CHECK ("status" IN ('enabled', 'paused'));--> statement-breakpoint
ALTER TABLE "sys_job_logs" ADD CONSTRAINT "sys_job_logs_trigger_type_chk" CHECK ("trigger_type" IN ('SCHEDULED', 'MANUAL'));--> statement-breakpoint
ALTER TABLE "sys_job_logs" ADD CONSTRAINT "sys_job_logs_status_chk" CHECK ("status" IN ('pending', 'running', 'success', 'failed'));--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_biz_type_chk" CHECK ("biz_type" IN ('general_attachment', 'standalone', 'user_avatar', 'export_artifact', 'import_error_report'));--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_status_chk" CHECK ("status" IN ('pending', 'ready', 'cleaned'));--> statement-breakpoint
ALTER TABLE "sys_export_jobs" ADD CONSTRAINT "sys_export_jobs_biz_type_chk" CHECK (char_length(btrim("biz_type")) > 0);--> statement-breakpoint
ALTER TABLE "sys_export_jobs" ADD CONSTRAINT "sys_export_jobs_status_chk" CHECK ("status" IN ('pending', 'processing', 'completed', 'failed', 'expired'));--> statement-breakpoint
ALTER TABLE "sys_login_logs" ADD CONSTRAINT "sys_login_logs_status_chk" CHECK ("status" IN ('success', 'failure'));--> statement-breakpoint
ALTER TABLE "sys_translations" ADD CONSTRAINT "sys_translations_non_default_locale_chk" CHECK ("locale" <> 'zh-CN');--> statement-breakpoint
ALTER TABLE "sys_translations" ADD CONSTRAINT "sys_translations_non_empty_json_chk" CHECK ("translations" <> '{}'::jsonb);--> statement-breakpoint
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
DROP TRIGGER IF EXISTS "sys_users_set_updated_at_trg" ON "sys_users";--> statement-breakpoint
CREATE TRIGGER "sys_users_set_updated_at_trg" BEFORE UPDATE ON "sys_users" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_sessions_set_updated_at_trg" ON "sys_sessions";--> statement-breakpoint
CREATE TRIGGER "sys_sessions_set_updated_at_trg" BEFORE UPDATE ON "sys_sessions" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_departments_set_updated_at_trg" ON "sys_departments";--> statement-breakpoint
CREATE TRIGGER "sys_departments_set_updated_at_trg" BEFORE UPDATE ON "sys_departments" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_roles_set_updated_at_trg" ON "sys_roles";--> statement-breakpoint
CREATE TRIGGER "sys_roles_set_updated_at_trg" BEFORE UPDATE ON "sys_roles" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_configs_set_updated_at_trg" ON "sys_configs";--> statement-breakpoint
CREATE TRIGGER "sys_configs_set_updated_at_trg" BEFORE UPDATE ON "sys_configs" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_dict_types_set_updated_at_trg" ON "sys_dict_types";--> statement-breakpoint
CREATE TRIGGER "sys_dict_types_set_updated_at_trg" BEFORE UPDATE ON "sys_dict_types" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_dict_data_set_updated_at_trg" ON "sys_dict_data";--> statement-breakpoint
CREATE TRIGGER "sys_dict_data_set_updated_at_trg" BEFORE UPDATE ON "sys_dict_data" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_jobs_set_updated_at_trg" ON "sys_jobs";--> statement-breakpoint
CREATE TRIGGER "sys_jobs_set_updated_at_trg" BEFORE UPDATE ON "sys_jobs" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_notices_set_updated_at_trg" ON "sys_notices";--> statement-breakpoint
CREATE TRIGGER "sys_notices_set_updated_at_trg" BEFORE UPDATE ON "sys_notices" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_translations_set_updated_at_trg" ON "sys_translations";--> statement-breakpoint
CREATE TRIGGER "sys_translations_set_updated_at_trg" BEFORE UPDATE ON "sys_translations" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
DROP TRIGGER IF EXISTS "sys_files_set_updated_at_trg" ON "sys_files";--> statement-breakpoint
CREATE TRIGGER "sys_files_set_updated_at_trg" BEFORE UPDATE ON "sys_files" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
