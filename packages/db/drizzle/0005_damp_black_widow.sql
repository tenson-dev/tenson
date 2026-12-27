ALTER TABLE "agent_models" ADD COLUMN "api" text;--> statement-breakpoint
ALTER TABLE "agent_models" ADD CONSTRAINT "agent_models_api_check" CHECK ("agent_models"."api" IS NULL OR ("agent_models"."type" = 'llm' AND "agent_models"."api" IN ('responses', 'chat-completions', 'anthropic', 'gemini')));--> statement-breakpoint
UPDATE "agent_models" AS m
SET "api" = COALESCE(
  (
    SELECT a."api"
    FROM "agent_model_assignments" AS a
    WHERE a."model_id" = m."id" AND a."api" IS NOT NULL
    ORDER BY CASE a."slot" WHEN 'chat' THEN 0 WHEN 'memory' THEN 1 ELSE 2 END
    LIMIT 1
  ),
  CASE c."provider"
    WHEN 'anthropic' THEN 'anthropic'
    WHEN 'gemini' THEN 'gemini'
    ELSE 'responses'
  END
)
FROM "agent_model_connections" AS c
WHERE m."connection_id" = c."id" AND m."type" = 'llm' AND m."api" IS NULL;
