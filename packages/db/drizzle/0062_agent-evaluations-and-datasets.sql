CREATE TABLE "agent_eval_datasets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"agent_slug" text,
	"cases" jsonb NOT NULL,
	"created_by" text,
	"dept_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agent_eval_run_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"eval_run_id" uuid NOT NULL,
	"case_id" text NOT NULL,
	"case_name" text NOT NULL,
	"prompt" text NOT NULL,
	"actual_output" text,
	"rule_passed" boolean,
	"rule_score" double precision,
	"judge_score" double precision,
	"judge_reason" text,
	"latency_ms" integer,
	"status" text NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_eval_run_items_eval_run_id_case_id_unique" UNIQUE("eval_run_id","case_id"),
	CONSTRAINT "agent_eval_run_items_status_check" CHECK ("agent_eval_run_items"."status" IN ('completed','failed'))
);
--> statement-breakpoint
CREATE TABLE "agent_eval_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dataset_id" uuid NOT NULL,
	"cases" jsonb NOT NULL,
	"agent_slug" text NOT NULL,
	"model_id" text,
	"model_name" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"total_cases" integer DEFAULT 0 NOT NULL,
	"completed_cases" integer DEFAULT 0 NOT NULL,
	"passed_cases" integer DEFAULT 0 NOT NULL,
	"avg_rule_score" double precision,
	"avg_judge_score" double precision,
	"error_message" text,
	"created_by" text,
	"dept_id" bigint,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_eval_runs_status_check" CHECK ("agent_eval_runs"."status" IN ('queued','running','completed','failed'))
);
--> statement-breakpoint
CREATE TABLE "agent_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_id" text NOT NULL,
	"run_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"user_id" text,
	"dept_id" bigint,
	"model_id" text,
	"model_name" text,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"subject_id" text,
	"score" double precision NOT NULL,
	"passed" boolean,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"comment" text,
	"evaluator_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_evaluations_delivery_id_unique" UNIQUE("delivery_id"),
	CONSTRAINT "agent_evaluations_source_check" CHECK ("agent_evaluations"."source" IN ('feedback','rule','judge')),
	CONSTRAINT "agent_evaluations_score_check" CHECK ("agent_evaluations"."score" BETWEEN 0 AND 1)
);
--> statement-breakpoint
ALTER TABLE "agent_eval_datasets" ADD CONSTRAINT "agent_eval_datasets_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_run_items" ADD CONSTRAINT "agent_eval_run_items_eval_run_id_agent_eval_runs_id_fk" FOREIGN KEY ("eval_run_id") REFERENCES "public"."agent_eval_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD CONSTRAINT "agent_eval_runs_dataset_id_agent_eval_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."agent_eval_datasets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD CONSTRAINT "agent_eval_runs_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_eval_datasets_name_idx" ON "agent_eval_datasets" USING btree ("name") WHERE "agent_eval_datasets"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "agent_eval_datasets_scope_idx" ON "agent_eval_datasets" USING btree ("dept_id","created_by");--> statement-breakpoint
CREATE INDEX "agent_eval_runs_history_idx" ON "agent_eval_runs" USING btree ("dataset_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_date_idx" ON "agent_evaluations" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_agent_idx" ON "agent_evaluations" USING btree ("agent_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_score_idx" ON "agent_evaluations" USING btree ("source","score","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_run_idx" ON "agent_evaluations" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "agent_evaluations_scope_idx" ON "agent_evaluations" USING btree ("dept_id","user_id");