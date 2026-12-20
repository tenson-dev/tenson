ALTER TABLE "agent_mcp_servers" ADD COLUMN "auth_mode" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mcp_servers" ADD COLUMN "auth_header_name" text;--> statement-breakpoint
ALTER TABLE "agent_mcp_servers" ADD COLUMN "custom_headers" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mcp_servers" ADD CONSTRAINT "agent_mcp_servers_auth_mode_check" CHECK ("agent_mcp_servers"."auth_mode" IN ('none', 'header', 'oauth2'));--> statement-breakpoint
UPDATE "agent_mcp_servers"
SET "auth_mode" = 'header', "auth_header_name" = "auth_header_names"[1]
WHERE cardinality("auth_header_names") > 0;
