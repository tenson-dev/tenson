-- Pre-check non-inet historical values before altering the column so invalid legacy text is
-- never silently nullified, and install a PostgreSQL `inet ~~* text` compatibility operator so
-- pre-0025 API processes issuing `ip ILIKE $1` continue serving during zero-downtime rollout.
DO $$
DECLARE
  bad_count integer;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'sys_login_logs'
      AND column_name = 'ip'
      AND udt_name <> 'inet'
  ) THEN
    SELECT count(*)::integer INTO bad_count
    FROM "sys_login_logs"
    WHERE "ip" IS NOT NULL AND NOT pg_input_is_valid("ip", 'inet');
    IF bad_count > 0 THEN
      RAISE EXCEPTION 'Cannot convert sys_login_logs.ip to inet: % row(s) contain non-inet IP values. Inspect with: SELECT id, ip FROM sys_login_logs WHERE ip IS NOT NULL AND NOT pg_input_is_valid(ip, ''inet'');', bad_count
        USING ERRCODE = '22P02';
    END IF;
  END IF;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.inet_ilike(inet, text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$
  SELECT host($1) ILIKE $2;
$$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_operator o
    JOIN pg_namespace n ON n.oid = o.oprnamespace
    WHERE n.nspname = 'public'
      AND o.oprname = '~~*'
      AND o.oprleft = 'inet'::regtype
      AND o.oprright = 'text'::regtype
  ) THEN
    CREATE OPERATOR public.~~* (
      LEFTARG = inet,
      RIGHTARG = text,
      FUNCTION = public.inet_ilike
    );
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "sys_login_logs"
  ALTER COLUMN "ip" TYPE inet
  USING "ip"::inet;
