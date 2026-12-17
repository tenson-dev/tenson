CREATE TABLE "agent_interrupts" (
	"interrupt_id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_at" bigint NOT NULL,
	"resolved_at" bigint,
	"payload" jsonb NOT NULL,
	"response" jsonb,
	"kind" text,
	"tool_call_id" text,
	"tool_name" text,
	"original_args" jsonb,
	"edited_args" jsonb,
	"decision" text,
	"decision_reason" text,
	"approver_id" text,
	"idempotency_key" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "agent_interrupts_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "agent_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"thread_id" text,
	"namespace" text NOT NULL,
	"key" text NOT NULL,
	"revision" text NOT NULL,
	"value" jsonb,
	"blobs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "agent_messages_namespace_key_unique" UNIQUE("namespace","key")
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"parent_run_id" text,
	"status" text NOT NULL,
	"trace_id" text,
	"started_at" bigint NOT NULL,
	"finished_at" bigint,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"user_id" text NOT NULL,
	"dept_id" bigint,
	"api_key_id" text,
	"title" text DEFAULT '' NOT NULL,
	"runtime_mode" text DEFAULT 'chat' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"activities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_interrupts" ADD CONSTRAINT "agent_interrupts_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_interrupts" ADD CONSTRAINT "agent_interrupts_approver_id_sys_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_threads" ADD CONSTRAINT "agent_threads_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_threads" ADD CONSTRAINT "agent_threads_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_interrupts_thread_idx" ON "agent_interrupts" USING btree ("thread_id","requested_at");--> statement-breakpoint
CREATE INDEX "agent_interrupts_run_idx" ON "agent_interrupts" USING btree ("run_id","requested_at");--> statement-breakpoint
CREATE INDEX "agent_messages_thread_idx" ON "agent_messages" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "agent_runs_thread_idx" ON "agent_runs" USING btree ("thread_id","started_at");--> statement-breakpoint
CREATE INDEX "agent_runs_parent_idx" ON "agent_runs" USING btree ("parent_run_id");--> statement-breakpoint
CREATE INDEX "agent_threads_owner_idx" ON "agent_threads" USING btree ("user_id","agent_id","api_key_id","updated_at");