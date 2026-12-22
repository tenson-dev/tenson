CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "agent_attachment_derivatives" (
	"file_id" bigint NOT NULL,
	"purpose" text NOT NULL,
	"page_number" integer DEFAULT 0 NOT NULL,
	"version" integer NOT NULL,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"object_key" text,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'generating' NOT NULL,
	"write_until" timestamp with time zone,
	"generated_at" timestamp with time zone,
	CONSTRAINT "agent_attachment_derivatives_pk" PRIMARY KEY("file_id","purpose","version","page_number"),
	CONSTRAINT "agent_attachment_derivatives_generation_unique" UNIQUE("generation"),
	CONSTRAINT "agent_attachment_derivatives_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "agent_attachment_derivatives_page_chk" CHECK ("agent_attachment_derivatives"."page_number"=0 or ("agent_attachment_derivatives"."purpose"='model' and "agent_attachment_derivatives"."page_number">0)),
	CONSTRAINT "agent_attachment_derivatives_purpose_chk" CHECK ("agent_attachment_derivatives"."purpose" in ('thumbnail','model')),
	CONSTRAINT "agent_attachment_derivatives_status_chk" CHECK ("agent_attachment_derivatives"."status" in ('generating','writing','ready','pending_cleanup')),
	CONSTRAINT "agent_attachment_derivatives_reservation_chk" CHECK (("agent_attachment_derivatives"."object_key" is null and "agent_attachment_derivatives"."size_bytes"=0 and "agent_attachment_derivatives"."status" in ('generating','pending_cleanup')) or ("agent_attachment_derivatives"."object_key" is not null and "agent_attachment_derivatives"."size_bytes">0 and "agent_attachment_derivatives"."status"<>'generating')),
	CONSTRAINT "agent_attachment_derivatives_deadline_chk" CHECK ("agent_attachment_derivatives"."status" not in ('generating','writing') or "agent_attachment_derivatives"."write_until" is not null)
);
--> statement-breakpoint
CREATE TABLE "agent_attachment_drafts" (
	"file_id" bigint PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"api_key_id" text
);
--> statement-breakpoint
CREATE TABLE "agent_attachment_probes" (
	"file_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason_code" text,
	"facts" jsonb,
	"requester" jsonb,
	"attempt" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_attachment_probes_pk" PRIMARY KEY("file_id","version"),
	CONSTRAINT "agent_attachment_probes_status_chk" CHECK ("agent_attachment_probes"."status" in ('pending','running','passed','rejected','failed')),
	CONSTRAINT "agent_attachment_probes_facts_chk" CHECK (("agent_attachment_probes"."status" = 'passed') = ("agent_attachment_probes"."facts" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_attachment_provider_handles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_id" bigint NOT NULL,
	"connection_id" text NOT NULL,
	"connection_version" integer NOT NULL,
	"provider" text NOT NULL,
	"remote_id" text,
	"expires_at" timestamp with time zone,
	"status" text NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "agent_provider_handles_status_chk" CHECK ("agent_attachment_provider_handles"."status" in ('uploading','ready','pending_cleanup','unconfirmed')),
	CONSTRAINT "agent_provider_handles_ready_chk" CHECK ("agent_attachment_provider_handles"."status" <> 'ready' or ("agent_attachment_provider_handles"."remote_id" is not null and "agent_attachment_provider_handles"."expires_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_attachment_transcription_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_id" bigint NOT NULL,
	"model_id" text NOT NULL,
	"model_name" text NOT NULL,
	"connection_id" text NOT NULL,
	"connection_version" integer NOT NULL,
	"rules_version" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"waiters" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_attachment_transcription_tasks_state_chk" CHECK ("agent_attachment_transcription_tasks"."status" in ('queued','running','failed') and ("agent_attachment_transcription_tasks"."status"='failed')=("agent_attachment_transcription_tasks"."error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_attachment_transcripts" (
	"file_id" bigint NOT NULL,
	"model_id" text NOT NULL,
	"model_name" text NOT NULL,
	"connection_id" text NOT NULL,
	"connection_version" integer NOT NULL,
	"rules_version" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"text_encrypted" text NOT NULL,
	"expires_at" timestamp with time zone DEFAULT clock_timestamp() + interval '24 hours' NOT NULL,
	CONSTRAINT "agent_attachment_transcripts_pk" PRIMARY KEY("file_id","model_id","model_name","connection_id","connection_version","rules_version","start_ms","end_ms"),
	CONSTRAINT "agent_attachment_transcripts_range_chk" CHECK ("agent_attachment_transcripts"."start_ms" >= 0 and "agent_attachment_transcripts"."end_ms" > "agent_attachment_transcripts"."start_ms" and "agent_attachment_transcripts"."end_ms" - "agent_attachment_transcripts"."start_ms" <= 60000)
);
--> statement-breakpoint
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
CREATE TABLE "agent_automations" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"user_id" text NOT NULL,
	"agent_slug" text NOT NULL,
	"trigger_type" text DEFAULT 'cron' NOT NULL,
	"run_at" timestamp with time zone,
	"access_level" text DEFAULT 'confirm' NOT NULL,
	"carry_last_result" boolean DEFAULT false NOT NULL,
	"approval_timeout_minutes" integer DEFAULT 1440 NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"paused_reason" text,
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
	CONSTRAINT "agent_automations_user_name_unique" UNIQUE("user_id","name"),
	CONSTRAINT "agent_automations_trigger" CHECK (("agent_automations"."trigger_type" = 'once' AND "agent_automations"."run_at" IS NOT NULL) OR ("agent_automations"."trigger_type" = 'cron' AND "agent_automations"."cron_expression" <> '')),
	CONSTRAINT "agent_automations_access" CHECK ("agent_automations"."access_level" IN ('read_only','confirm','auto_write')),
	CONSTRAINT "agent_automations_approval_timeout" CHECK ("agent_automations"."approval_timeout_minutes" BETWEEN 1 AND 10080),
	CONSTRAINT "agent_automations_timeout" CHECK ("agent_automations"."timeout_ms" BETWEEN 10000 AND 1800000),
	CONSTRAINT "agent_automations_status" CHECK ("agent_automations"."status" IN ('enabled','paused')),
	CONSTRAINT "agent_automations_overlap" CHECK ("agent_automations"."overlap_policy" = 'skip'),
	CONSTRAINT "agent_automations_prompt" CHECK (char_length("agent_automations"."prompt") BETWEEN 1 AND 8000)
);
--> statement-breakpoint
CREATE TABLE "agent_definition_knowledge_bases" (
	"definition_id" bigint NOT NULL,
	"knowledge_base_id" bigint NOT NULL,
	CONSTRAINT "knowledge_binding_pk" PRIMARY KEY("definition_id","knowledge_base_id")
);
--> statement-breakpoint
CREATE TABLE "agent_definitions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"system_prompt" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'disabled' NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"model_id" text,
	"api" text,
	"reasoning_effort" text,
	"fallback_model_ids" text[] DEFAULT '{}' NOT NULL,
	"attempt_timeout_ms" integer,
	"tools" text[] NOT NULL,
	"delegate_agent_slugs" text[] DEFAULT '{}'::text[] NOT NULL,
	"max_delegation_depth" integer DEFAULT 2 NOT NULL,
	"max_delegations_per_run" integer DEFAULT 5 NOT NULL,
	"code_mode_enabled" boolean DEFAULT false NOT NULL,
	"department_audit_skill" boolean DEFAULT false NOT NULL,
	"allowed_role_ids" bigint[] DEFAULT '{}'::bigint[] NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "agent_definitions_slug_unique" UNIQUE("slug"),
	CONSTRAINT "agent_definitions_builtin" CHECK ("agent_definitions"."is_builtin" = ("agent_definitions"."slug" = 'copilot') AND (NOT "agent_definitions"."is_builtin" OR ("agent_definitions"."deleted_at" IS NULL AND "agent_definitions"."status" = 'active' AND cardinality("agent_definitions"."allowed_role_ids") = 0))),
	CONSTRAINT "agent_definitions_model" CHECK (("agent_definitions"."model_id" IS NULL AND "agent_definitions"."api" IS NULL AND "agent_definitions"."reasoning_effort" IS NULL AND cardinality("agent_definitions"."fallback_model_ids") = 0 AND "agent_definitions"."attempt_timeout_ms" IS NULL) OR ("agent_definitions"."model_id" IS NOT NULL AND "agent_definitions"."api" IS NOT NULL AND "agent_definitions"."api" IN ('responses', 'chat-completions', 'anthropic', 'gemini') AND NOT ("agent_definitions"."model_id" = ANY("agent_definitions"."fallback_model_ids")) AND ("agent_definitions"."attempt_timeout_ms" IS NULL OR "agent_definitions"."attempt_timeout_ms" > 0))),
	CONSTRAINT "agent_definitions_delegation_depth" CHECK ("agent_definitions"."max_delegation_depth" BETWEEN 1 AND 5),
	CONSTRAINT "agent_definitions_delegations_per_run" CHECK ("agent_definitions"."max_delegations_per_run" BETWEEN 1 AND 20)
);
--> statement-breakpoint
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
	"expires_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	CONSTRAINT "agent_interrupts_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "agent_knowledge_bases" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_knowledge_bases_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"description" text NOT NULL,
	"dept_id" bigint NOT NULL,
	"allowed_role_ids" bigint[] DEFAULT '{}' NOT NULL,
	"embedding_model_id" text NOT NULL,
	"rerank_model_id" text,
	"chunk_size" integer NOT NULL,
	"chunk_overlap" integer NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"embedding_fingerprint" text,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_window" CHECK ("agent_knowledge_bases"."chunk_size" > "agent_knowledge_bases"."chunk_overlap" AND "agent_knowledge_bases"."chunk_overlap" >= 0),
	CONSTRAINT "knowledge_status" CHECK ("agent_knowledge_bases"."status" IN ('ready','needs_reindex'))
);
--> statement-breakpoint
CREATE TABLE "agent_knowledge_chunks" (
	"knowledge_base_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"location" jsonb NOT NULL,
	"content" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, content)) STORED,
	"embedding" vector NOT NULL,
	CONSTRAINT "agent_knowledge_chunks_knowledge_base_id_document_id_ordinal_pk" PRIMARY KEY("knowledge_base_id","document_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "agent_knowledge_documents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_knowledge_documents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"knowledge_base_id" bigint NOT NULL,
	"file_id" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" uuid DEFAULT gen_random_uuid() NOT NULL,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"error" text,
	"embedding_fingerprint" text,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_file" UNIQUE("knowledge_base_id","file_id"),
	CONSTRAINT "knowledge_document" UNIQUE("knowledge_base_id","id"),
	CONSTRAINT "knowledge_index_status" CHECK ("agent_knowledge_documents"."status" IN ('pending','processing','ready','failed','revoked'))
);
--> statement-breakpoint
CREATE TABLE "agent_mcp_servers" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"transport" text NOT NULL,
	"url" text NOT NULL,
	"auth_mode" text DEFAULT 'none' NOT NULL,
	"auth_header_name" text,
	"custom_headers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"oauth_config" jsonb,
	"oauth_client_secret_encrypted" text,
	"resource_policy" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prompt_policy" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"auth_headers_encrypted" text,
	"auth_header_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"required_permissions" text[] DEFAULT '{}'::text[] NOT NULL,
	"agent_ids" text[] DEFAULT ARRAY['copilot']::text[] NOT NULL,
	"tool_policy" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"timeout_ms" integer DEFAULT 10000 NOT NULL,
	"status" text DEFAULT 'disabled' NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_test_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_mcp_servers_slug_unique" UNIQUE("slug"),
	CONSTRAINT "agent_mcp_servers_auth_mode_check" CHECK ("agent_mcp_servers"."auth_mode" IN ('none', 'header', 'oauth2')),
	CONSTRAINT "agent_mcp_servers_transport_check" CHECK ("agent_mcp_servers"."transport" IN ('http', 'sse')),
	CONSTRAINT "agent_mcp_servers_status_check" CHECK ("agent_mcp_servers"."status" IN ('active', 'disabled')),
	CONSTRAINT "agent_mcp_servers_timeout_ms_check" CHECK ("agent_mcp_servers"."timeout_ms" BETWEEN 1000 AND 30000)
);
--> statement-breakpoint
CREATE TABLE "agent_mcp_user_tokens" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"server_id" bigint NOT NULL,
	"token_payload_encrypted" text NOT NULL,
	"expires_at" timestamp with time zone,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_mcp_user_tokens_user_id_server_id_unique" UNIQUE("user_id","server_id")
);
--> statement-breakpoint
CREATE TABLE "agent_memories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text DEFAULT '' NOT NULL,
	"user_id" text NOT NULL,
	"api_key_id" text DEFAULT '' NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"importance" double precision DEFAULT 0.5 NOT NULL,
	"embedding" vector,
	"embedding_model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_memories_kind_check" CHECK ("agent_memories"."kind" IN ('fact', 'preference'))
);
--> statement-breakpoint
CREATE TABLE "agent_memory_owners" (
	"tenant_id" text DEFAULT '' NOT NULL,
	"user_id" text NOT NULL,
	"api_key_id" text DEFAULT '' NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"legacy_imported" boolean DEFAULT false NOT NULL,
	CONSTRAINT "agent_memory_owners_tenant_id_user_id_api_key_id_pk" PRIMARY KEY("tenant_id","user_id","api_key_id")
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
CREATE TABLE "agent_model_assignments" (
	"slot" text PRIMARY KEY NOT NULL,
	"model_id" text NOT NULL,
	"api" text,
	"reasoning_effort" text,
	"fallback_model_ids" text[] DEFAULT '{}' NOT NULL,
	"attempt_timeout_ms" integer,
	"sample_percent" integer,
	CONSTRAINT "agent_model_assignments_sample_percent_check" CHECK (("agent_model_assignments"."slot" = 'evaluation' AND "agent_model_assignments"."sample_percent" IS NOT NULL AND "agent_model_assignments"."sample_percent" BETWEEN 0 AND 100)
        OR ("agent_model_assignments"."slot" <> 'evaluation' AND "agent_model_assignments"."sample_percent" IS NULL)),
	CONSTRAINT "agent_model_assignments_api_check" CHECK (("agent_model_assignments"."slot" IN ('memoryEmbedding', 'attachmentTranscription') AND "agent_model_assignments"."api" IS NULL AND "agent_model_assignments"."reasoning_effort" IS NULL)
        OR ("agent_model_assignments"."slot" IN ('chat', 'memory', 'evaluation') AND "agent_model_assignments"."api" IS NOT NULL
          AND "agent_model_assignments"."api" IN ('responses', 'chat-completions', 'anthropic', 'gemini'))),
	CONSTRAINT "agent_model_assignments_fallback_check" CHECK (("agent_model_assignments"."slot" IN ('chat', 'memory', 'evaluation') OR (cardinality("agent_model_assignments"."fallback_model_ids") = 0 AND "agent_model_assignments"."attempt_timeout_ms" IS NULL))
        AND NOT ("agent_model_assignments"."model_id" = ANY("agent_model_assignments"."fallback_model_ids"))
        AND ("agent_model_assignments"."attempt_timeout_ms" IS NULL OR "agent_model_assignments"."attempt_timeout_ms" > 0)),
	CONSTRAINT "agent_model_assignments_reasoning_check" CHECK ("agent_model_assignments"."reasoning_effort" IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'))
);
--> statement-breakpoint
CREATE TABLE "agent_model_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"base_url" text NOT NULL,
	"account_id" text NOT NULL,
	"gateway_id" text NOT NULL,
	"api_key_encrypted" text,
	"access_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "agent_model_connections_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "agent_models" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"name" text NOT NULL,
	"display_name" text NOT NULL,
	"type" text NOT NULL,
	"context_window" integer,
	"input_price_per_million" integer,
	"output_price_per_million" integer,
	"supports_vision" boolean DEFAULT false NOT NULL,
	"enabled" boolean NOT NULL,
	CONSTRAINT "agent_models_type_check" CHECK ("agent_models"."type" IN ('llm', 'embedding', 'rerank', 'asr')),
	CONSTRAINT "agent_models_window_check" CHECK ("agent_models"."context_window" IS NULL OR ("agent_models"."type" = 'llm' AND "agent_models"."context_window" > 0)),
	CONSTRAINT "agent_models_input_price_check" CHECK ("agent_models"."input_price_per_million" IS NULL OR ("agent_models"."type" IN ('llm','embedding') AND "agent_models"."input_price_per_million" >= 0)),
	CONSTRAINT "agent_models_output_price_check" CHECK ("agent_models"."output_price_per_million" IS NULL OR ("agent_models"."type" = 'llm' AND "agent_models"."output_price_per_million" >= 0)),
	CONSTRAINT "agent_models_vision_check" CHECK ("agent_models"."type" = 'llm' OR "agent_models"."supports_vision" = false)
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"automation_id" bigint,
	"thread_id" text NOT NULL,
	"parent_run_id" text,
	"submitted_message_id" text,
	"request_fingerprint" text,
	"status" text NOT NULL,
	"trace_id" text,
	"started_at" bigint NOT NULL,
	"finished_at" bigint,
	"sandbox_executions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "agent_runs_submission_pair" CHECK (("agent_runs"."submitted_message_id" IS NULL) = ("agent_runs"."request_fingerprint" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "agent_sandbox_config" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"mode" text NOT NULL,
	"endpoint" text NOT NULL,
	"credential_encrypted" text,
	"timeout_ms" integer NOT NULL,
	"cpu_limit" double precision NOT NULL,
	"disk_mb" integer NOT NULL,
	"memory_mb" integer NOT NULL,
	"max_output_bytes" integer NOT NULL,
	CONSTRAINT "agent_sandbox_singleton" CHECK ("agent_sandbox_config"."id"=1),
	CONSTRAINT "agent_sandbox_mode" CHECK ("agent_sandbox_config"."mode" IN ('disabled','remote','container_gateway'))
);
--> statement-breakpoint
CREATE TABLE "agent_skill_files" (
	"skill_id" bigint NOT NULL,
	"path" text NOT NULL,
	"kind" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"is_text" boolean NOT NULL,
	"sha256" text NOT NULL,
	"content" "bytea" NOT NULL,
	CONSTRAINT "agent_skill_files_skill_id_path_pk" PRIMARY KEY("skill_id","path")
);
--> statement-breakpoint
CREATE TABLE "agent_skills" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"content_md" text NOT NULL,
	"version" text,
	"license" text,
	"compatibility" text,
	"source_kind" text NOT NULL,
	"source_ref" text,
	"bundle_sha256" text NOT NULL,
	"has_scripts" boolean NOT NULL,
	"file_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"required_permissions" text[] NOT NULL,
	"agent_ids" text[] NOT NULL,
	"status" text DEFAULT 'disabled' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_skills_slug_unique" UNIQUE("slug")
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
	"pinned_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_daily_rollups" (
	"day" date NOT NULL,
	"user_id" text NOT NULL,
	"dept_id" bigint,
	"metric_code" text NOT NULL,
	"quantity" bigint NOT NULL,
	"estimated_cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint NOT NULL,
	CONSTRAINT "usage_daily_rollups_metric_code_day_dept_id_user_id_unique" UNIQUE NULLS NOT DISTINCT("metric_code","day","dept_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"idempotency_key" text NOT NULL,
	"user_id" text NOT NULL,
	"dept_id" bigint,
	"metric_code" text NOT NULL,
	"quantity" bigint NOT NULL,
	"estimated_cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint NOT NULL,
	"api_key_id" text,
	"app_id" text,
	"agent_id" text,
	"trace_id" text,
	"metadata" jsonb,
	"occurred_at" timestamp with time zone NOT NULL,
	"rolled_up_at" timestamp with time zone,
	CONSTRAINT "usage_events_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "usage_quotas" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" text NOT NULL,
	"dept_id" bigint,
	"user_id" text,
	"metric_code" text NOT NULL,
	"period" text NOT NULL,
	"quota_limit" bigint NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "usage_quotas_metric_code_scope_type_scope_id_period_unique" UNIQUE("metric_code","scope_type","scope_id","period"),
	CONSTRAINT "usage_quota_limit" CHECK ("usage_quotas"."quota_limit" BETWEEN 1 AND 9007199254740991 AND "usage_quotas"."period" IN ('minute','day','month','monthCost')),
	CONSTRAINT "usage_quota_target" CHECK (CASE "usage_quotas"."scope_type"
    WHEN 'dept' THEN "usage_quotas"."dept_id" IS NOT NULL AND "usage_quotas"."scope_id" = "usage_quotas"."dept_id"::text AND "usage_quotas"."user_id" IS NULL
    WHEN 'user' THEN "usage_quotas"."user_id" IS NOT NULL AND "usage_quotas"."scope_id" = "usage_quotas"."user_id" AND "usage_quotas"."dept_id" IS NULL
    WHEN 'global' THEN "usage_quotas"."scope_id" = '*' AND "usage_quotas"."user_id" IS NULL AND "usage_quotas"."dept_id" IS NULL
    WHEN 'agent' THEN "usage_quotas"."scope_id" <> '' AND "usage_quotas"."user_id" IS NULL AND "usage_quotas"."dept_id" IS NULL
    ELSE false END)
);
--> statement-breakpoint
ALTER TABLE "sys_files" DROP CONSTRAINT "sys_files_biz_type_chk";--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD COLUMN "actor_type" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD COLUMN "interrupt_id" text;--> statement-breakpoint
ALTER TABLE "sys_export_jobs" ADD COLUMN "quota_reservation" jsonb;--> statement-breakpoint
ALTER TABLE "sys_files" ADD COLUMN "storage_metered" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD COLUMN "action_url" text;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD COLUMN "recipient_user_ids" text[];--> statement-breakpoint
ALTER TABLE "sys_users" ADD COLUMN "banned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_attachment_derivatives" ADD CONSTRAINT "agent_attachment_derivatives_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_attachment_drafts" ADD CONSTRAINT "agent_attachment_drafts_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_attachment_probes" ADD CONSTRAINT "agent_attachment_probes_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_attachment_transcription_tasks" ADD CONSTRAINT "agent_attachment_transcription_tasks_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_attachment_transcripts" ADD CONSTRAINT "agent_attachment_transcripts_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automation_grants" ADD CONSTRAINT "agent_automation_grants_automation_id_agent_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."agent_automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automation_grants" ADD CONSTRAINT "agent_automation_grants_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_agent_slug_agent_definitions_slug_fk" FOREIGN KEY ("agent_slug") REFERENCES "public"."agent_definitions"("slug") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definition_knowledge_bases" ADD CONSTRAINT "knowledge_binding_definition_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."agent_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definition_knowledge_bases" ADD CONSTRAINT "knowledge_binding_base_fk" FOREIGN KEY ("knowledge_base_id") REFERENCES "public"."agent_knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD CONSTRAINT "agent_definitions_model_id_agent_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD CONSTRAINT "agent_definitions_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_datasets" ADD CONSTRAINT "agent_eval_datasets_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_run_items" ADD CONSTRAINT "agent_eval_run_items_eval_run_id_agent_eval_runs_id_fk" FOREIGN KEY ("eval_run_id") REFERENCES "public"."agent_eval_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD CONSTRAINT "agent_eval_runs_dataset_id_agent_eval_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."agent_eval_datasets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_runs" ADD CONSTRAINT "agent_eval_runs_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_interrupts" ADD CONSTRAINT "agent_interrupts_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_interrupts" ADD CONSTRAINT "agent_interrupts_approver_id_sys_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_embedding_model_id_agent_models_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_rerank_model_id_agent_models_id_fk" FOREIGN KEY ("rerank_model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_updated_by_sys_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD CONSTRAINT "agent_knowledge_chunks_knowledge_base_id_document_id_agent_knowledge_documents_knowledge_base_id_id_fk" FOREIGN KEY ("knowledge_base_id","document_id") REFERENCES "public"."agent_knowledge_documents"("knowledge_base_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_knowledge_base_id_agent_knowledge_bases_id_fk" FOREIGN KEY ("knowledge_base_id") REFERENCES "public"."agent_knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_updated_by_sys_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mcp_user_tokens" ADD CONSTRAINT "agent_mcp_user_tokens_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mcp_user_tokens" ADD CONSTRAINT "agent_mcp_user_tokens_server_id_agent_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."agent_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_memory_owners" ADD CONSTRAINT "agent_memory_owners_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_model_assignments" ADD CONSTRAINT "agent_model_assignments_model_id_agent_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_connection_id_agent_model_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."agent_model_connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_automation_id_agent_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."agent_automations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_skill_files" ADD CONSTRAINT "agent_skill_files_skill_id_agent_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."agent_skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_threads" ADD CONSTRAINT "agent_threads_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_threads" ADD CONSTRAINT "agent_threads_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_rollups" ADD CONSTRAINT "usage_daily_rollups_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_rollups" ADD CONSTRAINT "usage_daily_rollups_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_quotas" ADD CONSTRAINT "usage_quotas_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_quotas" ADD CONSTRAINT "usage_quotas_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_quotas" ADD CONSTRAINT "usage_quotas_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_attachment_derivatives_cleanup_idx" ON "agent_attachment_derivatives" USING btree ("status","write_until");--> statement-breakpoint
CREATE INDEX "agent_attachment_probes_queue_idx" ON "agent_attachment_probes" USING btree ("version","file_id") WHERE "agent_attachment_probes"."status" in ('pending','running');--> statement-breakpoint
CREATE UNIQUE INDEX "agent_provider_handles_active_idx" ON "agent_attachment_provider_handles" USING btree ("connection_id","connection_version","file_id") WHERE "agent_attachment_provider_handles"."status" in ('uploading', 'ready');--> statement-breakpoint
CREATE INDEX "agent_provider_handles_cleanup_idx" ON "agent_attachment_provider_handles" USING btree ("next_attempt_at") WHERE "agent_attachment_provider_handles"."status" <> 'unconfirmed';--> statement-breakpoint
CREATE INDEX "agent_provider_handles_file_idx" ON "agent_attachment_provider_handles" USING btree ("file_id") WHERE "agent_attachment_provider_handles"."status" in ('uploading', 'ready');--> statement-breakpoint
CREATE UNIQUE INDEX "agent_attachment_transcription_active_idx" ON "agent_attachment_transcription_tasks" USING btree ("file_id","model_id","model_name","connection_id","connection_version","rules_version") WHERE "agent_attachment_transcription_tasks"."status"<>'failed';--> statement-breakpoint
CREATE INDEX "agent_attachment_transcription_tasks_updated_idx" ON "agent_attachment_transcription_tasks" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "agent_attachment_transcripts_expiry_idx" ON "agent_attachment_transcripts" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "agent_automation_grants_user_idx" ON "agent_automation_grants" USING btree ("user_id","automation_id");--> statement-breakpoint
CREATE INDEX "agent_automations_user_status_idx" ON "agent_automations" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "agent_automations_agent_idx" ON "agent_automations" USING btree ("agent_slug");--> statement-breakpoint
CREATE INDEX "knowledge_definition_base_idx" ON "agent_definition_knowledge_bases" USING btree ("knowledge_base_id");--> statement-breakpoint
CREATE INDEX "agent_definitions_model_idx" ON "agent_definitions" USING btree ("model_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_eval_datasets_name_idx" ON "agent_eval_datasets" USING btree ("name") WHERE "agent_eval_datasets"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "agent_eval_datasets_scope_idx" ON "agent_eval_datasets" USING btree ("dept_id","created_by");--> statement-breakpoint
CREATE INDEX "agent_eval_runs_history_idx" ON "agent_eval_runs" USING btree ("dataset_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_date_idx" ON "agent_evaluations" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_agent_idx" ON "agent_evaluations" USING btree ("agent_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_score_idx" ON "agent_evaluations" USING btree ("source","score","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_evaluations_run_idx" ON "agent_evaluations" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "agent_evaluations_scope_idx" ON "agent_evaluations" USING btree ("dept_id","user_id");--> statement-breakpoint
CREATE INDEX "agent_interrupts_expiry_idx" ON "agent_interrupts" USING btree ("expires_at") WHERE "agent_interrupts"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "agent_interrupts_thread_idx" ON "agent_interrupts" USING btree ("thread_id","requested_at");--> statement-breakpoint
CREATE INDEX "agent_interrupts_run_idx" ON "agent_interrupts" USING btree ("run_id","requested_at");--> statement-breakpoint
CREATE INDEX "knowledge_dept_idx" ON "agent_knowledge_bases" USING btree ("dept_id");--> statement-breakpoint
CREATE INDEX "knowledge_search_idx" ON "agent_knowledge_chunks" USING gin ("search");--> statement-breakpoint
CREATE INDEX "knowledge_cosine_768_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::vector(768)) vector_cosine_ops) WHERE vector_dims(embedding) = 768;--> statement-breakpoint
CREATE INDEX "knowledge_cosine_1024_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::vector(1024)) vector_cosine_ops) WHERE vector_dims(embedding) = 1024;--> statement-breakpoint
CREATE INDEX "knowledge_cosine_1536_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE vector_dims(embedding) = 1536;--> statement-breakpoint
CREATE INDEX "knowledge_cosine_3072_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops) WHERE vector_dims(embedding) = 3072;--> statement-breakpoint
CREATE INDEX "knowledge_file_idx" ON "agent_knowledge_documents" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "agent_mcp_servers_status_idx" ON "agent_mcp_servers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "agent_memories_owner_created_idx" ON "agent_memories" USING btree ("tenant_id","user_id","api_key_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_memories_owner_model_idx" ON "agent_memories" USING btree ("tenant_id","user_id","api_key_id","embedding_model");--> statement-breakpoint
CREATE INDEX "agent_messages_thread_idx" ON "agent_messages" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "agent_model_assignments_model_idx" ON "agent_model_assignments" USING btree ("model_id");--> statement-breakpoint
CREATE INDEX "agent_models_connection_idx" ON "agent_models" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "agent_runs_automation_idx" ON "agent_runs" USING btree ("automation_id","started_at");--> statement-breakpoint
CREATE INDEX "agent_runs_thread_idx" ON "agent_runs" USING btree ("thread_id","started_at");--> statement-breakpoint
CREATE INDEX "agent_runs_parent_idx" ON "agent_runs" USING btree ("parent_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_runs_submission_idx" ON "agent_runs" USING btree ("thread_id","submitted_message_id") WHERE "agent_runs"."submitted_message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_runs_running_idx" ON "agent_runs" USING btree ("started_at") WHERE "agent_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "agent_threads_owner_idx" ON "agent_threads" USING btree ("user_id","agent_id","api_key_id","updated_at");--> statement-breakpoint
CREATE INDEX "agent_threads_owner_pin_idx" ON "agent_threads" USING btree ("user_id","agent_id","api_key_id","archived_at","pinned_at" DESC NULLS LAST,"updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "usage_events_pending_idx" ON "usage_events" USING btree ("id") WHERE "usage_events"."rolled_up_at" IS NULL;--> statement-breakpoint
CREATE INDEX "sys_attachments_agent_thread_idx" ON "sys_attachments" USING btree (split_part("entity_id", ':', 1)) WHERE "sys_attachments"."entity_type" = 'agent_message';--> statement-breakpoint
CREATE UNIQUE INDEX "sys_audit_logs_interrupt_id_idx" ON "sys_audit_logs" USING btree ("interrupt_id") WHERE "sys_audit_logs"."interrupt_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "sys_files_storage_metered_idx" ON "sys_files" USING btree ("dept_id","created_by","size_bytes") WHERE "sys_files"."storage_metered" AND "sys_files"."status" <> 'cleaned';--> statement-breakpoint
CREATE INDEX "sys_files_available_by_date_idx" ON "sys_files" USING btree ("created_at","id") WHERE "sys_files"."status" = 'ready' AND "sys_files"."expires_at" IS NULL;--> statement-breakpoint
CREATE INDEX "sys_users_banned_at_idx" ON "sys_users" USING btree ("banned_at") WHERE "sys_users"."banned_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD CONSTRAINT "sys_audit_logs_actor_type_check" CHECK ("sys_audit_logs"."actor_type" IN ('user', 'agent'));--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_biz_type_chk" CHECK ("sys_files"."biz_type" IN ('general_attachment', 'agent_attachment', 'standalone', 'user_avatar', 'export_artifact', 'import_error_report', 'import_source'));
--> statement-breakpoint
-- Scanning, deletion and retention all withdraw access by changing File status.
-- Revoke in that same transaction, even if an embedding request is in flight.
CREATE FUNCTION revoke_knowledge_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH revoked AS (
    UPDATE agent_knowledge_documents SET status = 'revoked', chunk_count = 0,
      error = NULL, embedding_fingerprint = NULL, updated_at = now()
    WHERE file_id = NEW.id AND status <> 'revoked'
    RETURNING knowledge_base_id, id
  )
  DELETE FROM agent_knowledge_chunks c USING revoked r
    WHERE c.knowledge_base_id = r.knowledge_base_id AND c.document_id = r.id;
  DELETE FROM sys_attachments WHERE file_id = NEW.id AND entity_type = 'knowledge_document';
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER revoke_knowledge_file AFTER UPDATE OF status ON sys_files
FOR EACH ROW WHEN (OLD.status = 'ready' AND NEW.status <> 'ready')
EXECUTE FUNCTION revoke_knowledge_file();
--> statement-breakpoint
INSERT INTO "agent_definitions" ("slug", "name", "status", "is_builtin", "department_audit_skill", "tools")
VALUES ('copilot', 'Copilot', 'active', true, true, ARRAY['countMyConversations', 'openUsers', 'requestUserStatus', 'updateUserStatus', 'listScheduledJobs', 'listFailedJobLogs', 'listNotices', 'getNoticeDetail', 'triggerScheduledJobRun', 'createNoticeDraft', 'updateNoticeDraft', 'countBannedUsers', 'exportBannedUsers', 'getDepartmentTree', 'listRoles', 'getRole', 'compareRoles', 'searchAuditLogs', 'searchLoginLogs', 'getSystemSettings', 'listAttachments', 'readAttachment', 'reviewDepartmentAudit', 'listMyAutomations', 'createMyAutomation', 'updateMyAutomationStatus']);
