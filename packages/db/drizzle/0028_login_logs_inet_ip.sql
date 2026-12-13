-- Isolated single-table column rewrite so reads on unrelated tables (e.g. sys_users) are never blocked.
ALTER TABLE "sys_login_logs"
  ALTER COLUMN "ip" TYPE inet
  USING CASE WHEN "ip" IS NOT NULL AND pg_input_is_valid("ip", 'inet') THEN "ip"::inet ELSE NULL END;
