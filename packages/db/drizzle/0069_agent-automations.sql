CREATE TABLE "agent_automations" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"department_id" bigint,
	"created_by" text,
	"agent_slug" text NOT NULL,
	"service_account_id" text NOT NULL,
	"cron_expression" text NOT NULL,
	"timezone" text NOT NULL,
	"prompt" text NOT NULL,
	"delivery" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'enabled' NOT NULL,
	"timeout_ms" integer DEFAULT 300000 NOT NULL,
	"overlap_policy" text DEFAULT 'skip' NOT NULL,
	"last_triggered_at" timestamp with time zone,
	"last_succeeded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_automations_dept_name_unique" UNIQUE("department_id","name"),
	CONSTRAINT "agent_automations_timeout" CHECK ("agent_automations"."timeout_ms" BETWEEN 10000 AND 1800000),
	CONSTRAINT "agent_automations_status" CHECK ("agent_automations"."status" IN ('enabled','paused')),
	CONSTRAINT "agent_automations_overlap" CHECK ("agent_automations"."overlap_policy" = 'skip'),
	CONSTRAINT "agent_automations_prompt" CHECK (char_length("agent_automations"."prompt") BETWEEN 1 AND 8000)
);
--> statement-breakpoint
ALTER TABLE "agent_runs" DROP CONSTRAINT "agent_runs_job_log_id_unique";--> statement-breakpoint
ALTER TABLE "agent_runs" DROP CONSTRAINT "agent_runs_job_log_id_sys_job_logs_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "automation_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_department_id_sys_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."sys_departments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_agent_slug_agent_definitions_slug_fk" FOREIGN KEY ("agent_slug") REFERENCES "public"."agent_definitions"("slug") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_service_account_id_sys_users_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."sys_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_automations_dept_status_idx" ON "agent_automations" USING btree ("department_id","status");--> statement-breakpoint
CREATE INDEX "agent_automations_agent_idx" ON "agent_automations" USING btree ("agent_slug");--> statement-breakpoint
CREATE INDEX "agent_automations_account_idx" ON "agent_automations" USING btree ("service_account_id");--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_automation_id_agent_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."agent_automations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_runs_automation_idx" ON "agent_runs" USING btree ("automation_id","started_at");--> statement-breakpoint
ALTER TABLE "agent_runs" DROP COLUMN "job_log_id";