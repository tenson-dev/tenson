CREATE TABLE "agent_observability_config" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"phoenix_enabled" boolean DEFAULT false NOT NULL,
	"phoenix_endpoint" text DEFAULT '' NOT NULL,
	"phoenix_api_key_encrypted" text,
	"langfuse_enabled" boolean DEFAULT false NOT NULL,
	"langfuse_base_url" text DEFAULT '' NOT NULL,
	"langfuse_public_key" text DEFAULT '' NOT NULL,
	"langfuse_secret_key_encrypted" text,
	"config_version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_observability_singleton" CHECK ("agent_observability_config"."id"=1)
);
--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD COLUMN "stop_after_write" boolean;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD COLUMN "retrieval_top_k" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD COLUMN "min_score" double precision;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD COLUMN "rerank_min_score" double precision DEFAULT 0.05 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD COLUMN "excerpt_max_chars" integer DEFAULT 800 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_models" ADD COLUMN "reasoning_efforts" text[];--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "knowledge_retrieval_top_k" CHECK ("agent_knowledge_bases"."retrieval_top_k" BETWEEN 1 AND 20);--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "knowledge_min_score" CHECK ("agent_knowledge_bases"."min_score" IS NULL OR "agent_knowledge_bases"."min_score" BETWEEN 0 AND 1);--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "knowledge_rerank_min_score" CHECK ("agent_knowledge_bases"."rerank_min_score" BETWEEN 0 AND 1);--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "knowledge_excerpt_max_chars" CHECK ("agent_knowledge_bases"."excerpt_max_chars" BETWEEN 100 AND 4000);--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_reasoning_efforts_check" CHECK ("agent_models"."reasoning_efforts" IS NULL OR "agent_models"."type" = 'llm');