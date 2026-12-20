import { z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";

const input = z.string().trim().min(1).max(16000);

// Keep the encoded file and prompt inside the standard 2 MiB JSON request limit.
const data = z
  .base64()
  .min(4)
  .max(1398104)
  .refine((value) => Buffer.byteLength(value, "base64") <= 1024 * 1024);
const image = z.strictObject({ mime: z.enum(["image/png", "image/jpeg", "image/webp"]), data });
const documents = z.array(input).min(1).max(10);
export const debugBody = z
  .discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("asr"),
      audio: z.strictObject({
        mime: z.enum(["audio/wav", "audio/mpeg", "audio/mp4", "audio/webm"]),
        data,
      }),
    }),
    z.strictObject({ type: z.literal("rerank"), input, documents }),
    z
      .strictObject({
        type: z.literal("embedding"),
        input: input.optional(),
        image: image.optional(),
        documents: documents.optional(),
      })
      .refine((body) => !!body.input || (!!body.image && !body.documents)),
    z
      .strictObject({
        type: z.literal("llm"),
        input: z.string().trim().max(16000).optional(),
        image: image.optional(),
        systemPrompt: input.optional(),
        temperature: z.number().min(0).max(2).optional(),
        topP: z.number().min(0.01).max(1).optional(),
        maxTokens: z.int().min(1).max(8192),
        reasoningEffort: z.enum(schema.agentReasoningEfforts).optional(),
      })
      .refine((body) => !!body.input || !!body.image),
  ])
  .openapi("AgentModelDebugBody");

const ranking = z.array(z.object({ index: z.int(), score: z.number() }));
const response = z.discriminatedUnion("type", [
  z.object({ type: z.literal("asr"), text: z.string() }),
  z.object({ type: z.literal("embedding"), embedding: z.array(z.number()) }),
  z.object({ type: z.literal("rerank"), results: ranking }),
  z.object({ type: z.literal("similarity"), dimension: z.int(), results: ranking }),
  z.object({
    type: z.literal("llm"),
    text: z.string(),
    reasoning: z.string().optional(),
    inputTokens: z.int().optional(),
    outputTokens: z.int().optional(),
  }),
]);
const elapsedMs = z.int().nonnegative();
export const debugResult = z
  .discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), elapsedMs, response }),
    z.object({
      ok: z.literal(false),
      elapsedMs,
      error: z.enum(["network", "timeout", "invalidResponse", "upstream"]),
      status: z.int().optional(),
    }),
  ])
  .openapi("AgentModelDebugResult");

export type DebugBody = z.output<typeof debugBody>;
export type DebugResult = z.output<typeof debugResult>;
export type DebugResponse = z.output<typeof response>;
