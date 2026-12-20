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
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_memory_owners" ADD CONSTRAINT "agent_memory_owners_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_memories_owner_created_idx" ON "agent_memories" USING btree ("tenant_id","user_id","api_key_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_memories_owner_model_idx" ON "agent_memories" USING btree ("tenant_id","user_id","api_key_id","embedding_model");