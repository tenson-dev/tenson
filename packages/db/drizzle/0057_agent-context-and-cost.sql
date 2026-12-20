ALTER TABLE "agent_models" ADD COLUMN "context_window" integer;--> statement-breakpoint
ALTER TABLE "agent_models" ADD COLUMN "input_price_per_million" integer;--> statement-breakpoint
ALTER TABLE "agent_models" ADD COLUMN "output_price_per_million" integer;--> statement-breakpoint
ALTER TABLE "usage_daily_rollups" ADD COLUMN "estimated_cost_micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "estimated_cost_micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_window_check" CHECK ("agent_models"."context_window" IS NULL OR ("agent_models"."type" = 'llm' AND "agent_models"."context_window" > 0));--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_input_price_check" CHECK ("agent_models"."input_price_per_million" IS NULL OR ("agent_models"."type" IN ('llm','embedding') AND "agent_models"."input_price_per_million" >= 0));--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_output_price_check" CHECK ("agent_models"."output_price_per_million" IS NULL OR ("agent_models"."type" = 'llm' AND "agent_models"."output_price_per_million" >= 0));