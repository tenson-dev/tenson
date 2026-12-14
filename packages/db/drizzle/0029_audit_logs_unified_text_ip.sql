-- drizzle-migration: per-statement
-- drizzle-migration: phase=contract
-- Contract phase (run after all pre-0025 replicas exit):
-- 1. Verifies replacement active partial unique indexes and retires legacy exact-case sys_users unique constraints
--    (unlocking archived username/email reuse only after every live replica filters `deleted_at IS NULL`).
-- 2. Unifies sys_audit_logs.ip from inet to text via zero-rewrite online batched column swap
--    (preserving pg_relation_filenode and avoiding long AccessExclusiveLock rewrites on large tables).
DO $$
DECLARE
  expected RECORD;
  actual RECORD;
BEGIN
  FOR expected IN
    SELECT *
    FROM (
      VALUES
        (
          'sys_users_active_username_uidx',
          'sys_users',
          'USING btree (lower(username)) WHERE (deleted_at IS NULL)',
          '(deleted_at IS NULL)'
        ),
        (
          'sys_users_active_email_uidx',
          'sys_users',
          'USING btree (lower(email)) WHERE (deleted_at IS NULL)',
          '(deleted_at IS NULL)'
        ),
        (
          'sys_departments_path_uidx',
          'sys_departments',
          'USING btree (path)',
          NULL
        )
    ) AS req(index_name, table_name, expected_clause, expected_predicate)
  LOOP
    SELECT
      t.relname AS table_name,
      i.indisunique AS is_unique,
      i.indisvalid AS is_valid,
      i.indisready AS is_ready,
      pg_get_indexdef(i.indexrelid) AS index_def,
      pg_get_expr(i.indpred, i.indrelid) AS predicate
    INTO actual
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = expected.index_name
    LIMIT 1;

    IF NOT FOUND
       OR actual.table_name IS DISTINCT FROM expected.table_name
       OR NOT actual.is_unique
       OR NOT actual.is_valid
       OR NOT actual.is_ready
       OR actual.predicate IS DISTINCT FROM expected.expected_predicate
       OR right(actual.index_def, char_length(expected.expected_clause)) IS DISTINCT FROM expected.expected_clause
    THEN
      RAISE EXCEPTION 'Required unique index "%" verification failed before retiring legacy constraints', expected.index_name;
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_email_unique";--> statement-breakpoint
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_username_unique";--> statement-breakpoint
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
