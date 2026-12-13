-- Drop legacy exact-case unique constraints only after 0026 has built and verified
-- `sys_users_active_username_uidx` and `sys_users_active_email_uidx`.
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_email_unique";--> statement-breakpoint
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_username_unique";
