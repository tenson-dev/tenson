CREATE TABLE "agent_model_assignments" (
	"slot" text PRIMARY KEY NOT NULL,
	"model_id" text NOT NULL,
	"api" text,
	"reasoning_effort" text,
	CONSTRAINT "agent_model_assignments_api_check" CHECK (("agent_model_assignments"."slot" = 'memoryEmbedding' AND "agent_model_assignments"."api" IS NULL AND "agent_model_assignments"."reasoning_effort" IS NULL)
        OR ("agent_model_assignments"."slot" IN ('chat', 'memory', 'evaluation') AND "agent_model_assignments"."api" IS NOT NULL
          AND "agent_model_assignments"."api" IN ('responses', 'chat-completions'))),
	CONSTRAINT "agent_model_assignments_reasoning_check" CHECK ("agent_model_assignments"."reasoning_effort" IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'))
);
--> statement-breakpoint
ALTER TABLE "agent_model_assignments" ADD CONSTRAINT "agent_model_assignments_model_id_agent_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_model_assignments_model_idx" ON "agent_model_assignments" USING btree ("model_id");