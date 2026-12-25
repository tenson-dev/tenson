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
ALTER TABLE "agent_knowledge_bases" DROP CONSTRAINT "knowledge_excerpt_max_chars";--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ALTER COLUMN "excerpt_max_chars" SET DEFAULT 2000;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ALTER COLUMN "search" DROP EXPRESSION IF EXISTS;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD COLUMN "chunk_strategy" text DEFAULT 'structure' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD COLUMN "parent_max_chars" integer DEFAULT 2000 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD COLUMN "section_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD COLUMN "heading_path" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_knowledge_sections" ADD CONSTRAINT "knowledge_section_document_fk" FOREIGN KEY ("knowledge_base_id","document_id") REFERENCES "public"."agent_knowledge_documents"("knowledge_base_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD CONSTRAINT "agent_knowledge_chunks_section_id_agent_knowledge_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."agent_knowledge_sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_section_idx" ON "agent_knowledge_chunks" USING btree ("section_id");--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "knowledge_chunk_strategy" CHECK ("agent_knowledge_bases"."chunk_strategy" IN ('structure','fixed'));--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "knowledge_parent_max_chars" CHECK ("agent_knowledge_bases"."parent_max_chars" BETWEEN 400 AND 8000);--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "knowledge_excerpt_max_chars" CHECK ("agent_knowledge_bases"."excerpt_max_chars" BETWEEN 100 AND 8000);--> statement-breakpoint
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
