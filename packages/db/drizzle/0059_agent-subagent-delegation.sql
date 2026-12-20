ALTER TABLE "agent_definitions" ADD COLUMN "delegate_agent_slugs" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD COLUMN "max_delegation_depth" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD COLUMN "max_delegations_per_run" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD CONSTRAINT "agent_definitions_delegation_depth" CHECK ("agent_definitions"."max_delegation_depth" BETWEEN 1 AND 5);--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD CONSTRAINT "agent_definitions_delegations_per_run" CHECK ("agent_definitions"."max_delegations_per_run" BETWEEN 1 AND 20);