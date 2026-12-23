import { z } from "zod";

const keywords = z.array(z.string().trim().min(1).max(256)).max(100);
export const evaluationCase = z
  .object({
    id: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(128),
    prompt: z.string().trim().min(1).max(8192),
    expectedKeywords: keywords.optional(),
    forbiddenKeywords: keywords.optional(),
    referenceAnswer: z.string().trim().min(1).max(8192).optional(),
    useJudge: z.boolean().optional(),
  })
  .strict()
  .refine((item) => !item.useJudge || !!item.referenceAnswer, { path: ["referenceAnswer"] });
export type EvaluationCase = z.output<typeof evaluationCase>;
