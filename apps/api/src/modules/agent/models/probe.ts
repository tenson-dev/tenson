import { z } from "zod";

import { connectionBase, modelHeaders, modelRequest } from "./connection";
import { isModelTypeSupported } from "./providers";
import type { AgentModelConnectionBody } from "./schema";

type ProbeInput = AgentModelConnectionBody & { type: string };

// A solid red 128×128 PNG keeps vision checks independent of external image hosts.
const image =
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACAAQMAAAD58POIAAAAA1BMVEX/AAAZ4gk3AAAAGUlEQVR4nGNgGAWjYBSMglEwCkbBKKAvAAAIgAABVbZk+AAAAABJRU5ErkJggg==";

const chatResult = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ role: z.literal("assistant"), content: z.string().trim().min(1) }),
      }),
    )
    .min(1),
});

const messageResult = z.object({
  type: z.literal("message"),
  role: z.literal("assistant"),
  content: z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .refine((blocks) => blocks.some((block) => block.type === "text" && block.text?.trim())),
});

const vector = z.object({ embedding: z.array(z.number()).min(1) });
const embeddingResult = z.object({ data: z.array(vector).length(1) });
const arkEmbeddingResult = z.object({ data: vector });

const rerankResult = z.object({
  results: z.array(z.object({ index: z.literal([0, 1]), relevance_score: z.number() })).length(1),
});

// The WAV contains a second of 16 kHz mono PCM silence. An empty transcript is a valid result.
const silence = Buffer.concat([
  Buffer.from("UklGRiR9AABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQB9AAA=", "base64"),
  Buffer.alloc(32_000),
]);
const transcriptionResult = z.object({ text: z.string() });

function buildProbe(input: ProbeInput, base: string) {
  const { name, type, provider } = input;
  const headers = modelHeaders(input);
  if (type === "asr") {
    if (provider === "openrouter") {
      return post(
        "audio/transcriptions",
        { input_audio: { data: silence.toString("base64"), format: "wav" } },
        transcriptionResult,
      );
    }
    const body = new FormData();
    body.set("model", name);
    body.set("file", new Blob([silence], { type: "audio/wav" }), "probe.wav");
    return {
      request: new Request(`${base}/audio/transcriptions`, { method: "POST", headers, body }),
      result: transcriptionResult,
    };
  }

  function post(path: string, payload: object, result: z.ZodType) {
    headers.set("content-type", "application/json");
    const request = new Request(`${base}/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: name, ...payload }),
    });
    return { request, result };
  }

  if (type === "embedding") {
    // 方舟把一组多模态内容合成一个向量，响应的 data 也是单个对象。
    if (provider === "ark") {
      return post(
        "embeddings/multimodal",
        { input: [{ type: "text", text: "test" }] },
        arkEmbeddingResult,
      );
    }
    return post("embeddings", { input: "test" }, embeddingResult);
  }
  if (type === "rerank")
    return post(
      "rerank",
      { query: "fruit", documents: ["apple", "chair"], top_n: 1 },
      rerankResult,
    );
  const imagePart =
    provider === "anthropic"
      ? { type: "image", source: { type: "base64", media_type: "image/png", data: image } }
      : { type: "image_url", image_url: { url: `data:image/png;base64,${image}` } };
  const content =
    type === "vision"
      ? [imagePart, { type: "text", text: "Name the color in one word." }]
      : "Reply OK.";
  const messages = [{ role: "user", content }];
  if (provider === "anthropic")
    return post("messages", { messages, max_tokens: 64 }, messageResult);
  return post("chat/completions", { messages }, chatResult);
}

export async function probeModel(
  input: ProbeInput,
  allowedHosts: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  if (!isModelTypeSupported(input.provider, input.type, input.name)) {
    throw new Error("Unsupported model type");
  }
  try {
    const { request, result } = buildProbe(input, connectionBase(input, allowedHosts));
    const send = modelRequest(allowedHosts, signal);
    if (result.safeParse(await send(request, 1024 * 1024)).success) return;
  } catch {
    // Header validation and upstream parse errors can contain the credential or parts of the response.
  }
  throw new Error("Model probe failed");
}
