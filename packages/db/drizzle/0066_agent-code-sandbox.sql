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
ALTER TABLE "agent_definitions" ADD COLUMN "code_mode_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "sandbox_executions" jsonb DEFAULT '[]'::jsonb NOT NULL;