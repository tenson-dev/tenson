CREATE TABLE "agent_knowledge_sections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_knowledge_sections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"knowledge_base_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"heading_path" text[] DEFAULT '{}' NOT NULL,
	"location" jsonb NOT NULL,
	"content" text NOT NULL,
	CONSTRAINT "knowledge_section" UNIQUE("knowledge_base_id","document_id","ordinal")
);
--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "knowledge_window";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "knowledge_retrieval_top_k";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "knowledge_min_score";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "knowledge_rerank_min_score";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "knowledge_excerpt_max_chars";--> statement-breakpoint
ALTER TABLE "agent_model_assignments" DROP CONSTRAINT "agent_model_assignments_api_check";--> statement-breakpoint
ALTER TABLE "agent_model_assignments" ADD CONSTRAINT "agent_model_assignments_api_check" CHECK (("agent_model_assignments"."slot" IN ('memoryEmbedding', 'attachmentTranscription', 'knowledgeEmbedding', 'knowledgeRerank') AND "agent_model_assignments"."api" IS NULL AND "agent_model_assignments"."reasoning_effort" IS NULL)
        OR ("agent_model_assignments"."slot" IN ('chat', 'memory', 'evaluation') AND "agent_model_assignments"."api" IS NOT NULL
          AND "agent_model_assignments"."api" IN ('responses', 'chat-completions', 'anthropic', 'gemini')));--> statement-breakpoint

-- Both assignments come from one Knowledge Base, even if its rerank model is unavailable.
WITH latest AS (
  SELECT kb.embedding_model_id, rerank.id AS rerank_model_id
  FROM agent_knowledge_bases kb
  JOIN agent_models embedding ON embedding.id = kb.embedding_model_id AND embedding.enabled
  LEFT JOIN agent_models rerank ON rerank.id = kb.rerank_model_id AND rerank.enabled
  ORDER BY kb.updated_at DESC, kb.id DESC
  LIMIT 1
)
INSERT INTO agent_model_assignments (slot, model_id)
SELECT 'knowledgeEmbedding', embedding_model_id FROM latest
UNION ALL
SELECT 'knowledgeRerank', rerank_model_id FROM latest WHERE rerank_model_id IS NOT NULL
ON CONFLICT (slot) DO NOTHING;
--> statement-breakpoint
-- Compare indexed bases with the effective assignment, including any pre-existing selection.
UPDATE agent_knowledge_bases kb
SET status = 'needs_reindex'
FROM agent_model_assignments assignment
WHERE assignment.slot = 'knowledgeEmbedding'
  AND kb.embedding_fingerprint IS NOT NULL
  AND kb.embedding_model_id <> assignment.model_id;
--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "agent_knowledge_bases_embedding_model_id_agent_models_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "agent_knowledge_bases_rerank_model_id_agent_models_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ALTER COLUMN "search" DROP EXPRESSION IF EXISTS;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD COLUMN "section_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD COLUMN "heading_path" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_knowledge_sections" ADD CONSTRAINT "knowledge_section_document_fk" FOREIGN KEY ("knowledge_base_id","document_id") REFERENCES "public"."agent_knowledge_documents"("knowledge_base_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD CONSTRAINT "agent_knowledge_chunks_section_id_agent_knowledge_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."agent_knowledge_sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_section_idx" ON "agent_knowledge_chunks" USING btree ("section_id");--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "embedding_model_id";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "rerank_model_id";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "chunk_size";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "chunk_overlap";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "retrieval_top_k";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "min_score";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "rerank_min_score";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "excerpt_max_chars";--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "knowledge_document_error" CHECK ("agent_knowledge_documents"."error" IN ('parse','embedding','queue','ocr_required','parser_unavailable'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.revoke_knowledge_file() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  WITH revoked AS (
    UPDATE agent_knowledge_documents SET status = 'revoked', chunk_count = 0,
      error = NULL, embedding_fingerprint = NULL, updated_at = now()
    WHERE file_id = NEW.id AND status <> 'revoked'
    RETURNING knowledge_base_id, id
  )
  DELETE FROM agent_knowledge_chunks c USING revoked r
    WHERE c.knowledge_base_id = r.knowledge_base_id AND c.document_id = r.id;
  DELETE FROM agent_knowledge_sections s USING agent_knowledge_documents d
    WHERE d.file_id = NEW.id AND s.knowledge_base_id = d.knowledge_base_id AND s.document_id = d.id;
  DELETE FROM sys_attachments WHERE file_id = NEW.id AND entity_type = 'knowledge_document';
  RETURN NEW;
END;
$$;
