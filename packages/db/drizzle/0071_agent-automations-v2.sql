CREATE TABLE "agent_automation_grants" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"automation_id" bigint NOT NULL,
	"user_id" text NOT NULL,
	"tool_name" text NOT NULL,
	"risk_level" text DEFAULT 'write' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_automation_grants_auto_tool_unique" UNIQUE("automation_id","tool_name"),
	CONSTRAINT "agent_automation_grants_risk" CHECK ("agent_automation_grants"."risk_level" IN ('write','destructive'))
);
--> statement-breakpoint
ALTER TABLE "agent_automations" ADD COLUMN "trigger_type" text DEFAULT 'cron' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD COLUMN "run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD COLUMN "access_level" text DEFAULT 'confirm' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD COLUMN "carry_last_result" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD COLUMN "approval_timeout_minutes" integer DEFAULT 1440 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD COLUMN "paused_reason" text;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD COLUMN "action_url" text;--> statement-breakpoint
ALTER TABLE "agent_automation_grants" ADD CONSTRAINT "agent_automation_grants_automation_id_agent_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."agent_automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automation_grants" ADD CONSTRAINT "agent_automation_grants_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_automation_grants_user_idx" ON "agent_automation_grants" USING btree ("user_id","automation_id");--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_trigger" CHECK (("agent_automations"."trigger_type" = 'once' AND "agent_automations"."run_at" IS NOT NULL) OR ("agent_automations"."trigger_type" = 'cron' AND "agent_automations"."cron_expression" <> ''));--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_access" CHECK ("agent_automations"."access_level" IN ('read_only','confirm','auto_write'));--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_approval_timeout" CHECK ("agent_automations"."approval_timeout_minutes" BETWEEN 1 AND 10080);
--> statement-breakpoint
-- Preserve custom tool choices and ordering on existing installations.
UPDATE "agent_definitions" AS d
SET "tools" = d."tools" || ARRAY(
  SELECT name FROM unnest(ARRAY['listMyAutomations','createMyAutomation','updateMyAutomationStatus']) AS t(name)
  WHERE NOT (name = ANY(d."tools"))
)
WHERE d."is_builtin" AND d."slug" = 'copilot'
AND NOT d."tools" @> ARRAY['listMyAutomations','createMyAutomation','updateMyAutomationStatus'];
