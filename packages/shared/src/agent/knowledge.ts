import { z } from "zod";

export const knowledgeLocationSchema = z.object({
  unit: z.enum(["page", "paragraph", "line", "row", "slide"]),
  start: z.int().positive(),
  end: z.int().positive(),
  sheet: z.string().optional(),
});

export type KnowledgeLocation = z.output<typeof knowledgeLocationSchema>;
export const knowledgeDocumentErrors = [
  "parse",
  "embedding",
  "queue",
  "ocr_required",
  "parser_unavailable",
] as const;
export const knowledgeChunkStrategies = ["structure", "fixed"] as const;
export const knowledgeIndexFields = {
  chunkStrategy: z.enum(knowledgeChunkStrategies).default("structure"),
  parentMaxChars: z.int().min(400).max(8000).default(2000),
  excerptMaxChars: z.int().min(100).max(8000).default(2000),
};
export const knowledgeSectionSchema = z.object({
  ordinal: z.int().positive(),
  location: knowledgeLocationSchema,
  content: z.string(),
  headingPath: z.array(z.string()),
});
export const knowledgeChunkSchema = knowledgeSectionSchema.extend({
  sectionId: z.int().positive().nullable(),
  section: knowledgeSectionSchema.nullable().optional(),
});

export const knowledgeHitSchema = z.object({
  knowledgeBaseId: z.int().positive(),
  documentId: z.int().positive(),
  documentName: z.string(),
  sectionId: z.int().positive().nullable().optional(),
  headingPath: z.array(z.string()).default([]),
  ordinal: z.int().positive(),
  location: knowledgeLocationSchema,
  content: z.string(),
  hybridScore: z.number(),
  rerankScore: z.number().nullable(),
});
export type KnowledgeHit = z.output<typeof knowledgeHitSchema>;
export function knowledgeHitKey({
  sectionId,
  documentId,
  ordinal,
}: Pick<KnowledgeHit, "sectionId" | "documentId" | "ordinal">) {
  return String(sectionId ?? `${documentId}:${ordinal}`);
}

export const knowledgeSearchSchema = z.strictObject({
  query: z.string().trim().min(1).max(2048),
  topK: z.int().min(1).max(20),
  minScore: z.number().min(0).max(1).optional(),
});
export const knowledgeResultSchema = z.object({
  rerankStatus: z.enum(["disabled", "applied", "degraded", "skipped"]),
  hits: z.array(knowledgeHitSchema),
});

export const knowledgeSourcesSchema = z.object({
  sources: z.array(
    knowledgeHitSchema.omit({ content: true }).extend({
      excerpt: z.string(),
      rerankStatus: knowledgeResultSchema.shape.rerankStatus,
    }),
  ),
});
