import { z } from "zod";

export const knowledgeLocationSchema = z.object({
  unit: z.enum(["page", "paragraph", "line", "row", "slide"]),
  start: z.int().positive(),
  end: z.int().positive(),
  sheet: z.string().optional(),
});

export const knowledgeHitSchema = z.object({
  knowledgeBaseId: z.int().positive(),
  documentId: z.int().positive(),
  documentName: z.string(),
  ordinal: z.int().positive(),
  location: knowledgeLocationSchema,
  content: z.string(),
  hybridScore: z.number(),
  rerankScore: z.number().nullable(),
});
export type KnowledgeHit = z.output<typeof knowledgeHitSchema>;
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
