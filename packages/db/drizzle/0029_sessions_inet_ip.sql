-- Pre-check non-inet historical values before altering Session IP storage so invalid legacy text
-- is never silently nullified during upgrade.
DO $$
DECLARE
  bad_count integer;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'sys_sessions'
      AND column_name = 'ip_address'
      AND udt_name <> 'inet'
  ) THEN
    SELECT count(*)::integer INTO bad_count
    FROM "sys_sessions"
    WHERE "ip_address" IS NOT NULL AND NOT pg_input_is_valid("ip_address", 'inet');
    IF bad_count > 0 THEN
      RAISE EXCEPTION 'Cannot convert sys_sessions.ip_address to inet: % row(s) contain non-inet IP values. Inspect with: SELECT id, ip_address FROM sys_sessions WHERE ip_address IS NOT NULL AND NOT pg_input_is_valid(ip_address, ''inet'');', bad_count
        USING ERRCODE = '22P02';
    END IF;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "sys_sessions"
  ALTER COLUMN "ip_address" TYPE inet
  USING "ip_address"::inet;
