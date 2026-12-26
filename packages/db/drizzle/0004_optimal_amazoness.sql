CREATE TABLE "agent_definition_versions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"definition_id" bigint NOT NULL,
	"version_number" integer NOT NULL,
	"model_name" text,
	"system_prompt" text DEFAULT '' NOT NULL,
	"model_id" text,
	"api" text,
	"reasoning_effort" text,
	"fallback_model_ids" text[] DEFAULT '{}' NOT NULL,
	"attempt_timeout_ms" integer,
	"tools" text[] NOT NULL,
	"delegate_agent_slugs" text[] DEFAULT '{}'::text[] NOT NULL,
	"max_delegation_depth" integer DEFAULT 2 NOT NULL,
	"max_delegations_per_run" integer DEFAULT 5 NOT NULL,
	"stop_after_write" boolean,
	"code_mode_enabled" boolean DEFAULT false NOT NULL,
	"department_audit_skill" boolean DEFAULT false NOT NULL,
	"knowledge_base_ids" bigint[] DEFAULT '{}' NOT NULL,
	"skill_ids" bigint[] DEFAULT '{}' NOT NULL,
	"mcp_server_ids" bigint[] DEFAULT '{}' NOT NULL,
	"binding_snapshots" jsonb NOT NULL,
	"release_note" text DEFAULT '' NOT NULL,
	"rolled_back_from_version" integer,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_version_number" UNIQUE("definition_id","version_number"),
	CONSTRAINT "agent_version_owner" UNIQUE("definition_id","id"),
	CONSTRAINT "agent_version_order" CHECK ("agent_definition_versions"."version_number">0 AND ("agent_definition_versions"."rolled_back_from_version" IS NULL OR "agent_definition_versions"."rolled_back_from_version" BETWEEN 1 AND "agent_definition_versions"."version_number"-1)),
	CONSTRAINT "agent_definition_versions_model" CHECK (("agent_definition_versions"."model_id" IS NULL AND "agent_definition_versions"."api" IS NULL AND "agent_definition_versions"."reasoning_effort" IS NULL AND cardinality("agent_definition_versions"."fallback_model_ids") = 0 AND "agent_definition_versions"."attempt_timeout_ms" IS NULL) OR ("agent_definition_versions"."model_id" IS NOT NULL AND "agent_definition_versions"."api" IS NOT NULL AND "agent_definition_versions"."api" IN ('responses', 'chat-completions', 'anthropic', 'gemini') AND NOT ("agent_definition_versions"."model_id" = ANY("agent_definition_versions"."fallback_model_ids")) AND ("agent_definition_versions"."attempt_timeout_ms" IS NULL OR "agent_definition_versions"."attempt_timeout_ms" > 0))),
	CONSTRAINT "agent_definition_versions_delegation_depth" CHECK ("agent_definition_versions"."max_delegation_depth" BETWEEN 1 AND 5),
	CONSTRAINT "agent_definition_versions_delegations_per_run" CHECK ("agent_definition_versions"."max_delegations_per_run" BETWEEN 1 AND 20)
);
--> statement-breakpoint
CREATE TABLE "agent_run_retrievals" (
	"run_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"tool_call_id" text NOT NULL,
	"delegation_path" text[] DEFAULT '{}' NOT NULL,
	"agent_slug" text NOT NULL,
	"definition_version_number" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"knowledge_base_id" bigint NOT NULL,
	"knowledge_base_name" text NOT NULL,
	"document_id" bigint NOT NULL,
	"document_name" text NOT NULL,
	"section_id" bigint,
	"heading_path" text[] NOT NULL,
	"ordinal" integer NOT NULL,
	"location" jsonb NOT NULL,
	"hybrid_score" double precision NOT NULL,
	"rerank_score" double precision,
	"rerank_status" text NOT NULL,
	"excerpt" text NOT NULL,
	CONSTRAINT "agent_run_retrievals_run_id_sequence_pk" PRIMARY KEY("run_id","sequence"),
	CONSTRAINT "agent_run_excerpt_limit" CHECK (char_length("agent_run_retrievals"."excerpt") <= 500)
);
--> statement-breakpoint
CREATE TABLE "agent_run_tool_calls" (
	"run_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"tool_call_id" text NOT NULL,
	"delegation_path" text[] DEFAULT '{}' NOT NULL,
	"agent_slug" text NOT NULL,
	"definition_version_number" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tool_name" text NOT NULL,
	"kind" text NOT NULL,
	"risk_level" text,
	"status" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"from_cache" boolean DEFAULT false NOT NULL,
	"interrupt_id" text,
	"args_summary" jsonb,
	"args_truncated" boolean DEFAULT false NOT NULL,
	"args_original_bytes" integer,
	"output_summary" jsonb,
	"output_truncated" boolean DEFAULT false NOT NULL,
	"output_original_bytes" integer,
	"error_code" text,
	"error_message" text,
	CONSTRAINT "agent_run_tool_calls_run_id_sequence_pk" PRIMARY KEY("run_id","sequence")
);
--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP CONSTRAINT "agent_definitions_model";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP CONSTRAINT "agent_definitions_delegation_depth";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP CONSTRAINT "agent_definitions_delegations_per_run";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP CONSTRAINT "agent_definitions_model_id_agent_models_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_interrupts" DROP CONSTRAINT "agent_interrupts_thread_id_agent_threads_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_runs" DROP CONSTRAINT "agent_runs_thread_id_agent_threads_id_fk";
--> statement-breakpoint
DROP INDEX "agent_definitions_model_idx";--> statement-breakpoint
ALTER TABLE "agent_interrupts" ALTER COLUMN "thread_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ALTER COLUMN "thread_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD COLUMN "published_version_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD COLUMN "draft" jsonb;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD COLUMN "definition_version_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD COLUMN "definition_version_number" integer;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD COLUMN "is_draft" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD COLUMN "base_version_number" integer;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD COLUMN "prompt_snapshot" text;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD COLUMN "config_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "agent_evaluations" ADD COLUMN "definition_version_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_evaluations" ADD COLUMN "definition_version_number" integer;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "definition_version_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "definition_version_number" integer;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "definition_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "agent_slug" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "dept_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "api_key_id" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "origin_thread_id" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "thread_title_snapshot" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "authz_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "agent_definition_versions" ADD CONSTRAINT "agent_definition_versions_definition_id_agent_definitions_id_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."agent_definitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definition_versions" ADD CONSTRAINT "agent_definition_versions_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_retrievals" ADD CONSTRAINT "agent_run_retrievals_run_id_agent_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_tool_calls" ADD CONSTRAINT "agent_run_tool_calls_run_id_agent_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD CONSTRAINT "agent_definitions_published_fk" FOREIGN KEY ("id","published_version_id") REFERENCES "public"."agent_definition_versions"("definition_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD CONSTRAINT "agent_eval_runs_definition_version_id_agent_definition_versions_id_fk" FOREIGN KEY ("definition_version_id") REFERENCES "public"."agent_definition_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_evaluations" ADD CONSTRAINT "agent_evaluations_definition_version_id_agent_definition_versions_id_fk" FOREIGN KEY ("definition_version_id") REFERENCES "public"."agent_definition_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_interrupts" ADD CONSTRAINT "agent_interrupts_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_definition_version_id_agent_definition_versions_id_fk" FOREIGN KEY ("definition_version_id") REFERENCES "public"."agent_definition_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_definition_id_agent_definitions_id_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."agent_definitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Snapshot before retiring any binding source, including disabled and retired definitions.
INSERT INTO agent_definition_versions (
  definition_id, version_number, system_prompt, model_id, model_name, api, reasoning_effort,
  fallback_model_ids, attempt_timeout_ms, tools, delegate_agent_slugs, max_delegation_depth,
  max_delegations_per_run, stop_after_write, code_mode_enabled, department_audit_skill,
  knowledge_base_ids, skill_ids, mcp_server_ids, binding_snapshots, created_by, created_at
)
SELECT d.id, 1, d.system_prompt, d.model_id, m.name, d.api, d.reasoning_effort,
  d.fallback_model_ids, d.attempt_timeout_ms, d.tools, d.delegate_agent_slugs, d.max_delegation_depth,
  d.max_delegations_per_run, d.stop_after_write, d.code_mode_enabled, d.department_audit_skill,
  coalesce(k.ids, '{}'), coalesce(s.ids, '{}'), coalesce(p.ids, '{}'),
  jsonb_build_object(
    'knowledgeBases', coalesce(k.names, '{}'), 'skills', coalesce(s.names, '{}'),
    'mcpServers', coalesce(p.names, '{}'), 'models', coalesce((
      SELECT jsonb_object_agg(id, coalesce(nullif(display_name, ''), name)) FROM agent_models
      WHERE id = d.model_id OR id = ANY(d.fallback_model_ids)
    ), '{}')
  ), d.created_by, d.updated_at
FROM agent_definitions d
LEFT JOIN agent_models m ON m.id = d.model_id
CROSS JOIN LATERAL (
  SELECT array_agg(b.id ORDER BY b.id) ids, jsonb_object_agg(b.id, b.name) names
  FROM agent_definition_knowledge_bases l JOIN agent_knowledge_bases b ON b.id = l.knowledge_base_id
  WHERE l.definition_id = d.id
) k
CROSS JOIN LATERAL (
  SELECT array_agg(id ORDER BY id) ids, jsonb_object_agg(id, name) names
  FROM agent_skills WHERE d.slug = ANY(agent_ids)
) s
CROSS JOIN LATERAL (
  SELECT array_agg(id ORDER BY id) ids, jsonb_object_agg(id, name) names
  FROM agent_mcp_servers WHERE d.slug = ANY(agent_ids)
) p;
--> statement-breakpoint
UPDATE agent_definitions d SET published_version_id = v.id
FROM agent_definition_versions v WHERE v.definition_id = d.id;
--> statement-breakpoint
-- Thread ownership is known. Pre-version runs have no verifiable execution version.
UPDATE agent_runs r SET
  origin_thread_id = t.id, thread_title_snapshot = t.title, agent_slug = t.agent_id,
  user_id = t.user_id, dept_id = t.dept_id, api_key_id = t.api_key_id, definition_id = d.id
FROM agent_threads t LEFT JOIN agent_definitions d ON d.slug = t.agent_id
WHERE t.id = r.thread_id;
--> statement-breakpoint
DROP TABLE agent_definition_knowledge_bases;
--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "system_prompt";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "model_id";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "api";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "reasoning_effort";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "fallback_model_ids";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "attempt_timeout_ms";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "tools";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "delegate_agent_slugs";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "max_delegation_depth";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "max_delegations_per_run";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "stop_after_write";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "code_mode_enabled";--> statement-breakpoint
ALTER TABLE "agent_definitions" DROP COLUMN "department_audit_skill";--> statement-breakpoint
ALTER TABLE "agent_mcp_servers" DROP COLUMN "agent_ids";--> statement-breakpoint
ALTER TABLE "agent_skills" DROP COLUMN "agent_ids";