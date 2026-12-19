CREATE TABLE "agent_model_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"base_url" text NOT NULL,
	"account_id" text NOT NULL,
	"gateway_id" text NOT NULL,
	"api_key_encrypted" text,
	CONSTRAINT "agent_model_connections_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "agent_models" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"name" text NOT NULL,
	"display_name" text NOT NULL,
	"type" text NOT NULL,
	"enabled" boolean NOT NULL,
	CONSTRAINT "agent_models_type_check" CHECK ("agent_models"."type" IN ('chat', 'embedding', 'rerank', 'vision', 'asr'))
);
--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_connection_id_agent_model_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."agent_model_connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_models_connection_idx" ON "agent_models" USING btree ("connection_id");