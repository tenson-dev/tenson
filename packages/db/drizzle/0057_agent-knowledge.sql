CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "agent_knowledge_bases" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_knowledge_bases_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"description" text NOT NULL,
	"dept_id" bigint NOT NULL,
	"allowed_role_ids" bigint[] DEFAULT '{}' NOT NULL,
	"embedding_model_id" text NOT NULL,
	"rerank_model_id" text,
	"chunk_size" integer NOT NULL,
	"chunk_overlap" integer NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"embedding_fingerprint" text,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_window" CHECK ("agent_knowledge_bases"."chunk_size" > "agent_knowledge_bases"."chunk_overlap" AND "agent_knowledge_bases"."chunk_overlap" >= 0),
	CONSTRAINT "knowledge_status" CHECK ("agent_knowledge_bases"."status" IN ('ready','needs_reindex'))
);
--> statement-breakpoint
CREATE TABLE "agent_knowledge_chunks" (
	"knowledge_base_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"location" jsonb NOT NULL,
	"content" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, content)) STORED,
	"embedding" vector NOT NULL,
	CONSTRAINT "agent_knowledge_chunks_knowledge_base_id_document_id_ordinal_pk" PRIMARY KEY("knowledge_base_id","document_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "agent_knowledge_documents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_knowledge_documents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"knowledge_base_id" bigint NOT NULL,
	"file_id" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" uuid DEFAULT gen_random_uuid() NOT NULL,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"error" text,
	"embedding_fingerprint" text,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_file" UNIQUE("knowledge_base_id","file_id"),
	CONSTRAINT "knowledge_document" UNIQUE("knowledge_base_id","id"),
	CONSTRAINT "knowledge_index_status" CHECK ("agent_knowledge_documents"."status" IN ('pending','processing','ready','failed','revoked'))
);
--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_embedding_model_id_agent_models_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_rerank_model_id_agent_models_id_fk" FOREIGN KEY ("rerank_model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_updated_by_sys_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_chunks" ADD CONSTRAINT "agent_knowledge_chunks_knowledge_base_id_document_id_agent_knowledge_documents_knowledge_base_id_id_fk" FOREIGN KEY ("knowledge_base_id","document_id") REFERENCES "public"."agent_knowledge_documents"("knowledge_base_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_knowledge_base_id_agent_knowledge_bases_id_fk" FOREIGN KEY ("knowledge_base_id") REFERENCES "public"."agent_knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_knowledge_documents" ADD CONSTRAINT "agent_knowledge_documents_updated_by_sys_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_dept_idx" ON "agent_knowledge_bases" USING btree ("dept_id");--> statement-breakpoint
CREATE INDEX "knowledge_search_idx" ON "agent_knowledge_chunks" USING gin ("search");--> statement-breakpoint
CREATE INDEX "knowledge_cosine_768_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::vector(768)) vector_cosine_ops) WHERE vector_dims(embedding) = 768;--> statement-breakpoint
CREATE INDEX "knowledge_cosine_1024_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::vector(1024)) vector_cosine_ops) WHERE vector_dims(embedding) = 1024;--> statement-breakpoint
CREATE INDEX "knowledge_cosine_1536_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE vector_dims(embedding) = 1536;--> statement-breakpoint
CREATE INDEX "knowledge_cosine_3072_idx" ON "agent_knowledge_chunks" USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops) WHERE vector_dims(embedding) = 3072;--> statement-breakpoint
CREATE INDEX "knowledge_file_idx" ON "agent_knowledge_documents" USING btree ("file_id");
--> statement-breakpoint
-- Scanning, deletion and retention all withdraw access by changing File status.
-- Revoke in that same transaction, even if an embedding request is in flight.
CREATE FUNCTION revoke_knowledge_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH revoked AS (
    UPDATE agent_knowledge_documents SET status = 'revoked', chunk_count = 0,
      error = NULL, embedding_fingerprint = NULL, updated_at = now()
    WHERE file_id = NEW.id AND status <> 'revoked'
    RETURNING knowledge_base_id, id
  )
  DELETE FROM agent_knowledge_chunks c USING revoked r
    WHERE c.knowledge_base_id = r.knowledge_base_id AND c.document_id = r.id;
  DELETE FROM sys_attachments WHERE file_id = NEW.id AND entity_type = 'knowledge_document';
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER revoke_knowledge_file AFTER UPDATE OF status ON sys_files
FOR EACH ROW WHEN (OLD.status = 'ready' AND NEW.status <> 'ready')
EXECUTE FUNCTION revoke_knowledge_file();
