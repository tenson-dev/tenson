import {
  knowledgeChunkStrategies,
  knowledgeDocumentErrors,
  type KnowledgeLocation,
} from "@tenson/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { vector } from "../custom-types/vector";
import { agentModels, agentDefinitions } from "./agent";
import { sysUsers } from "./auth";
import { sysDepartments } from "./departments";
import { sysFiles } from "./files";

const idColumn = (name: string) => bigint(name, { mode: "number" });
const audit = () => ({
  createdBy: text("created_by")
    .notNull()
    .references(() => sysUsers.id),
  updatedBy: text("updated_by")
    .notNull()
    .references(() => sysUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentKnowledgeBases = pgTable(
  "agent_knowledge_bases",
  {
    id: idColumn("id").primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    deptId: idColumn("dept_id")
      .notNull()
      .references(() => sysDepartments.id),
    allowedRoleIds: idColumn("allowed_role_ids").array().notNull().default([]),
    embeddingModelId: text("embedding_model_id")
      .notNull()
      .references(() => agentModels.id),
    rerankModelId: text("rerank_model_id").references(() => agentModels.id),
    chunkStrategy: text("chunk_strategy", { enum: knowledgeChunkStrategies })
      .notNull()
      .default("structure"),
    parentMaxChars: integer("parent_max_chars").notNull().default(2000),
    chunkSize: integer("chunk_size").notNull(),
    chunkOverlap: integer("chunk_overlap").notNull(),
    retrievalTopK: integer("retrieval_top_k").notNull().default(5),
    minScore: doublePrecision("min_score"),
    rerankMinScore: doublePrecision("rerank_min_score").notNull().default(0.05),
    excerptMaxChars: integer("excerpt_max_chars").notNull().default(2000),
    status: text("status", { enum: ["ready", "needs_reindex"] })
      .notNull()
      .default("ready"),
    embeddingFingerprint: text("embedding_fingerprint"),
    ...audit(),
  },
  (t) => [
    index("knowledge_dept_idx").on(t.deptId),
    check("knowledge_chunk_strategy", sql`${t.chunkStrategy} IN ('structure','fixed')`),
    check("knowledge_parent_max_chars", sql`${t.parentMaxChars} BETWEEN 400 AND 8000`),
    check("knowledge_window", sql`${t.chunkSize} > ${t.chunkOverlap} AND ${t.chunkOverlap} >= 0`),
    check("knowledge_retrieval_top_k", sql`${t.retrievalTopK} BETWEEN 1 AND 20`),
    check("knowledge_min_score", sql`${t.minScore} IS NULL OR ${t.minScore} BETWEEN 0 AND 1`),
    check("knowledge_rerank_min_score", sql`${t.rerankMinScore} BETWEEN 0 AND 1`),
    check("knowledge_excerpt_max_chars", sql`${t.excerptMaxChars} BETWEEN 100 AND 8000`),
    check("knowledge_status", sql`${t.status} IN ('ready','needs_reindex')`),
  ],
);

export const agentKnowledgeDocuments = pgTable(
  "agent_knowledge_documents",
  {
    id: idColumn("id").primaryKey().generatedAlwaysAsIdentity(),
    knowledgeBaseId: idColumn("knowledge_base_id")
      .notNull()
      .references(() => agentKnowledgeBases.id, { onDelete: "cascade" }),
    fileId: idColumn("file_id")
      .notNull()
      .references(() => sysFiles.id),
    status: text("status", { enum: ["pending", "processing", "ready", "failed", "revoked"] })
      .notNull()
      .default("pending"),
    // A new attempt invalidates queued work and late replies from the previous one.
    attempt: uuid("attempt").notNull().defaultRandom(),
    chunkCount: integer("chunk_count").notNull().default(0),
    error: text("error", { enum: knowledgeDocumentErrors }),
    embeddingFingerprint: text("embedding_fingerprint"),
    ...audit(),
  },
  (t) => [
    check(
      "knowledge_document_error",
      sql`${t.error} IN ('parse','embedding','queue','ocr_required','parser_unavailable')`,
    ),
    unique("knowledge_file").on(t.knowledgeBaseId, t.fileId),
    unique("knowledge_document").on(t.knowledgeBaseId, t.id),
    index("knowledge_file_idx").on(t.fileId),
    check(
      "knowledge_index_status",
      sql`${t.status} IN ('pending','processing','ready','failed','revoked')`,
    ),
  ],
);

export const agentKnowledgeSections = pgTable(
  "agent_knowledge_sections",
  {
    id: idColumn("id").primaryKey().generatedAlwaysAsIdentity(),
    knowledgeBaseId: idColumn("knowledge_base_id").notNull(),
    documentId: idColumn("document_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    headingPath: text("heading_path").array().notNull().default([]),
    location: jsonb("location").$type<KnowledgeLocation>().notNull(),
    content: text("content").notNull(),
  },
  (t) => [
    unique("knowledge_section").on(t.knowledgeBaseId, t.documentId, t.ordinal),
    foreignKey({
      name: "knowledge_section_document_fk",
      columns: [t.knowledgeBaseId, t.documentId],
      foreignColumns: [agentKnowledgeDocuments.knowledgeBaseId, agentKnowledgeDocuments.id],
    }).onDelete("cascade"),
  ],
);

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
export const agentKnowledgeChunks = pgTable(
  "agent_knowledge_chunks",
  {
    knowledgeBaseId: idColumn("knowledge_base_id").notNull(),
    documentId: idColumn("document_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    sectionId: idColumn("section_id").references(() => agentKnowledgeSections.id, {
      onDelete: "cascade",
    }),
    headingPath: text("heading_path").array().notNull().default([]),
    location: jsonb("location").$type<KnowledgeLocation>().notNull(),
    content: text("content").notNull(),
    search: tsvector("search"),
    embedding: vector("embedding").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.knowledgeBaseId, t.documentId, t.ordinal] }),
    foreignKey({
      columns: [t.knowledgeBaseId, t.documentId],
      foreignColumns: [agentKnowledgeDocuments.knowledgeBaseId, agentKnowledgeDocuments.id],
    }).onDelete("cascade"),
    index("knowledge_section_idx").on(t.sectionId),
    index("knowledge_search_idx").using("gin", t.search),
    // pgvector requires a dimension on each HNSW expression. Query with the matching
    // vector_dims predicate and cast. Other dimensions retain exact cosine search.
    ...[768, 1024, 1536, 3072].map((d) => {
      const type = d > 2000 ? "halfvec" : "vector";
      return index(`knowledge_cosine_${d}_idx`)
        .using("hnsw", sql.raw(`(embedding::${type}(${d})) ${type}_cosine_ops`))
        .where(sql.raw(`vector_dims(embedding) = ${d}`));
    }),
  ],
);

export const agentDefinitionKnowledgeBases = pgTable(
  "agent_definition_knowledge_bases",
  {
    definitionId: idColumn("definition_id").notNull(),
    knowledgeBaseId: idColumn("knowledge_base_id").notNull(),
  },
  (t) => [
    foreignKey({
      name: "knowledge_binding_definition_fk",
      columns: [t.definitionId],
      foreignColumns: [agentDefinitions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "knowledge_binding_base_fk",
      columns: [t.knowledgeBaseId],
      foreignColumns: [agentKnowledgeBases.id],
    }).onDelete("cascade"),
    primaryKey({ name: "knowledge_binding_pk", columns: [t.definitionId, t.knowledgeBaseId] }),
    index("knowledge_definition_base_idx").on(t.knowledgeBaseId),
  ],
);
