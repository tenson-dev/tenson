ALTER TABLE "agent_model_assignments" DROP CONSTRAINT "agent_model_assignments_api_check";--> statement-breakpoint
ALTER TABLE "agent_model_assignments" ADD COLUMN "fallback_model_ids" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_model_assignments" ADD COLUMN "attempt_timeout_ms" integer;--> statement-breakpoint
ALTER TABLE "agent_model_assignments" ADD CONSTRAINT "agent_model_assignments_fallback_check" CHECK (("agent_model_assignments"."slot" IN ('chat', 'memory', 'evaluation') OR (cardinality("agent_model_assignments"."fallback_model_ids") = 0 AND "agent_model_assignments"."attempt_timeout_ms" IS NULL))
        AND NOT ("agent_model_assignments"."model_id" = ANY("agent_model_assignments"."fallback_model_ids"))
        AND ("agent_model_assignments"."attempt_timeout_ms" IS NULL OR "agent_model_assignments"."attempt_timeout_ms" > 0));--> statement-breakpoint
ALTER TABLE "agent_model_assignments" ADD CONSTRAINT "agent_model_assignments_api_check" CHECK (("agent_model_assignments"."slot" IN ('memoryEmbedding', 'attachmentTranscription') AND "agent_model_assignments"."api" IS NULL AND "agent_model_assignments"."reasoning_effort" IS NULL)
        OR ("agent_model_assignments"."slot" IN ('chat', 'memory', 'evaluation') AND "agent_model_assignments"."api" IS NOT NULL
          AND "agent_model_assignments"."api" IN ('responses', 'chat-completions', 'anthropic', 'gemini')));