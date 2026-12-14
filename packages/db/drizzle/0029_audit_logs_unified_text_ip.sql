-- drizzle-migration: per-statement
-- drizzle-migration: phase=contract
-- Unifies sys_audit_logs.ip from inet to text via zero-rewrite online batched column swap
-- (preserving pg_relation_filenode and avoiding long AccessExclusiveLock rewrites on large tables).
-- For zero-downtime rolling upgrades from 0024, run DB_MIGRATION_PHASE=expand (through 0028) first,
-- roll out new API replicas (compatible with both inet and text), then run default migrate (0029).
DO $$ BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'sys_audit_logs'
      AND column_name = 'ip'
      AND udt_name = 'inet'
  ) THEN
    ALTER TABLE "sys_audit_logs" ADD COLUMN IF NOT EXISTS "ip_text" text;
  END IF;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.sync_audit_log_ip_text()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.ip IS NULL THEN
    NEW.ip_text := NULL;
  ELSIF (family(NEW.ip) = 4 AND masklen(NEW.ip) = 32) OR (family(NEW.ip) = 6 AND masklen(NEW.ip) = 128) THEN
    NEW.ip_text := host(NEW.ip);
  ELSE
    NEW.ip_text := text(NEW.ip);
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'sys_audit_logs'
      AND column_name = 'ip'
      AND udt_name = 'inet'
  ) THEN
    CREATE OR REPLACE TRIGGER "sys_audit_logs_sync_ip_text_trg"
      BEFORE INSERT OR UPDATE ON "sys_audit_logs"
      FOR EACH ROW EXECUTE FUNCTION public.sync_audit_log_ip_text();
  END IF;
END $$;--> statement-breakpoint
-- drizzle-migration: batch-backfill-audit-log-ip
SELECT 1;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'sys_audit_logs'
      AND column_name = 'ip'
      AND udt_name = 'inet'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'sys_audit_logs'
      AND column_name = 'ip_text'
  ) THEN
    UPDATE "sys_audit_logs"
    SET "ip_text" = CASE
      WHEN masklen("ip") = CASE WHEN family("ip") = 4 THEN 32 ELSE 128 END THEN host("ip")
      ELSE text("ip")
    END
    WHERE "ip" IS NOT NULL AND "ip_text" IS NULL;
    DROP TRIGGER IF EXISTS "sys_audit_logs_sync_ip_text_trg" ON "sys_audit_logs";
    ALTER TABLE "sys_audit_logs" DROP COLUMN "ip";
    ALTER TABLE "sys_audit_logs" RENAME COLUMN "ip_text" TO "ip";
  END IF;
  CREATE OR REPLACE TRIGGER "sys_audit_logs_validate_ip_trg"
    BEFORE INSERT OR UPDATE ON "sys_audit_logs"
    FOR EACH ROW EXECUTE FUNCTION public.validate_inet_ip_text('ip');
END $$;--> statement-breakpoint
DROP FUNCTION IF EXISTS public.sync_audit_log_ip_text();
