CREATE TABLE "agent_mcp_servers" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"transport" text NOT NULL,
	"url" text NOT NULL,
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
	CONSTRAINT "agent_mcp_servers_transport_check" CHECK ("agent_mcp_servers"."transport" IN ('http', 'sse')),
	CONSTRAINT "agent_mcp_servers_status_check" CHECK ("agent_mcp_servers"."status" IN ('active', 'disabled')),
	CONSTRAINT "agent_mcp_servers_timeout_ms_check" CHECK ("agent_mcp_servers"."timeout_ms" BETWEEN 1000 AND 30000)
);
--> statement-breakpoint
CREATE INDEX "agent_mcp_servers_status_idx" ON "agent_mcp_servers" USING btree ("status");