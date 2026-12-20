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
ALTER TABLE "agent_mcp_servers" ADD COLUMN "oauth_config" jsonb;--> statement-breakpoint
ALTER TABLE "agent_mcp_servers" ADD COLUMN "oauth_client_secret_encrypted" text;--> statement-breakpoint
ALTER TABLE "agent_mcp_servers" ADD COLUMN "resource_policy" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mcp_servers" ADD COLUMN "prompt_policy" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mcp_user_tokens" ADD CONSTRAINT "agent_mcp_user_tokens_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mcp_user_tokens" ADD CONSTRAINT "agent_mcp_user_tokens_server_id_agent_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."agent_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;