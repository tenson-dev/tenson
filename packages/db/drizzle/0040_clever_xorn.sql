CREATE TABLE "agent_skills" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"content_md" text NOT NULL,
	"required_permissions" text[] NOT NULL,
	"agent_ids" text[] NOT NULL,
	"status" text DEFAULT 'disabled' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_skills_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "sys_users" ADD COLUMN "banned_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "sys_users_banned_at_idx" ON "sys_users" USING btree ("banned_at") WHERE "sys_users"."banned_at" IS NOT NULL;