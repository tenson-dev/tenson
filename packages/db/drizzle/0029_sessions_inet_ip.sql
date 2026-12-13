-- Isolated single-table column rewrite for Session IP storage.
ALTER TABLE "sys_sessions"
  ALTER COLUMN "ip_address" TYPE inet
  USING CASE WHEN "ip_address" IS NOT NULL AND pg_input_is_valid("ip_address", 'inet') THEN "ip_address"::inet ELSE NULL END;
