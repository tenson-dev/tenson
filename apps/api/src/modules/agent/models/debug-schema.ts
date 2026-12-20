import { z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";

const input = z.string().trim().min(1).max(16000);
const languageParameters = {
  systemPrompt: input.optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0.01).max(1).optional(),
  maxTokens: z.int().min(1).max(8192),
  reasoningEffort: z.enum(schema.agentReasoningEfforts).optional(),
};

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
        ...languageParameters,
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

export const streamDebugBody = z
  .strictObject({
    messages: z
      .array(
        z.strictObject({
          role: z.enum(["user", "assistant"]),
          content: z
            .string()
            .min(1)
            .max(16000)
            .refine((text) => !!text.trim()),
        }),
      )
      .min(1)
      .max(64)
      .refine(
        (messages) =>
          messages.reduce((bytes, message) => bytes + Buffer.byteLength(message.content), 0) <=
          256 * 1024,
      ),
    ...languageParameters,
    maxTokens: languageParameters.maxTokens.optional(),
    api: z.enum(schema.agentModelApis).optional(),
  })
  .openapi("AgentModelStreamDebugBody");

const tokenCount = z.int().nonnegative().nullable();
export const streamDebugEvent = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("text"), delta: z.string() }),
    z.object({ type: z.literal("reasoning"), delta: z.string() }),
    z.object({
      type: z.literal("done"),
      ttftMs: elapsedMs,
      elapsedMs,
      tokensPerSecond: z.number().nonnegative().nullable(),
      usage: z.object({
        inputTokens: tokenCount,
        outputTokens: tokenCount,
        totalTokens: tokenCount,
      }),
    }),
    z.object({ type: z.literal("error") }),
  ])
  .openapi("AgentModelStreamDebugEvent");
export type StreamDebugBody = z.output<typeof streamDebugBody>;
export type StreamDebugEvent = z.output<typeof streamDebugEvent>;
