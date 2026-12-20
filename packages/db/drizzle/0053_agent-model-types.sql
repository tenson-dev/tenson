ALTER TABLE "agent_models" DROP CONSTRAINT "agent_models_type_check";--> statement-breakpoint
ALTER TABLE "agent_models" ADD COLUMN "supports_vision" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "agent_models" SET "type" = 'llm', "supports_vision" = true WHERE "type" = 'vision';--> statement-breakpoint
UPDATE "agent_models" SET "type" = 'llm' WHERE "type" = 'chat';--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_vision_check" CHECK ("agent_models"."type" = 'llm' OR "agent_models"."supports_vision" = false);--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_type_check" CHECK ("agent_models"."type" IN ('llm', 'embedding', 'rerank', 'asr'));