ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "locale" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "timezone" text;
