import { z } from "zod";

import {
  connectionBase,
  modelHeaders,
  modelRequest,
  ModelHttpError,
  InvalidModelResponse,
  type RemoteConnection,
} from "./connection";
import type { DebugBody, DebugResult, DebugResponse } from "./debug-schema";

type Target = RemoteConnection & { name: string };
const tokens = z.int().nonnegative().optional();
const completion = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          role: z.literal("assistant"),
          content: z.string().trim().min(1),
          reasoning_content: z.string().nullish(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: tokens, completion_tokens: tokens }).nullish(),
});
const message = z.object({
  type: z.literal("message"),
  role: z.literal("assistant"),
  content: z.array(
    z.object({ type: z.string(), text: z.string().optional(), thinking: z.string().optional() }),
  ),
  usage: z.object({ input_tokens: tokens, output_tokens: tokens }).nullish(),
});

const vector = z.array(z.number()).min(1);
const batch = z.object({
  data: z.array(z.object({ index: z.int().optional(), embedding: vector })),
});
const arkVector = z.object({ data: z.object({ embedding: vector }) });

function compareVectors([query, ...candidates]: number[][]): DebugResponse {
  const magnitude = (v: number[]) => Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
  const norm = magnitude(query!);
  const results = candidates.map((candidate, index) => {
    if (candidate.length !== query!.length) throw new InvalidModelResponse();
    const dot = candidate.reduce((sum, x, i) => sum + x * query![i]!, 0);
    const score = dot / (norm * magnitude(candidate));
    // A zero vector has no direction, so reporting zero similarity would be misleading.
    if (!Number.isFinite(score)) throw new InvalidModelResponse();
    return { index, score };
  });
  return {
    type: "similarity",
    dimension: query!.length,
    results: results.sort((a, b) => b.score - a.score),
  };
}

const ranked = z.object({
  results: z.array(z.object({ index: z.int().nonnegative(), relevance_score: z.number() })),
});
export async function invokeModel(
  target: Target,
  body: DebugBody,
  hosts: readonly string[],
  signal: AbortSignal | undefined,
  mode: "probe" | "debug",
): Promise<DebugResponse> {
  const base = connectionBase(target, hosts);
  const send = modelRequest(hosts, signal);
  const headers = modelHeaders(target);
  const post = (path: string, payload: object) => {
    headers.set("content-type", "application/json");
    return send(
      new Request(`${base}/${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: target.name, ...payload }),
      }),
      1024 * 1024,
    );
  };
  if (body.type === "rerank") {
    const { input, documents } = body;
    const limit = mode === "probe" ? 1 : documents.length;
    const { results } = ranked.parse(
      await post("rerank", { query: input, documents, top_n: limit }),
    );
    if (
      results.length !== limit ||
      results.some((row) => row.index >= documents.length) ||
      new Set(results.map((row) => row.index)).size !== limit
    )
      throw new InvalidModelResponse();
    return {
      type: "rerank",
      results: results.map(({ index, relevance_score }) => ({ index, score: relevance_score })),
    };
  }
  if (body.type === "embedding") {
    const inputs = body.input ? [body.input, ...(body.documents ?? [])] : [];
    const vectors: number[][] = [];
    if (target.provider === "ark") {
      // Ark fuses a list of multimodal parts into one vector. Each candidate needs its own call.
      for (const text of inputs) {
        const reply = await post("embeddings/multimodal", { input: [{ type: "text", text }] });
        vectors.push(arkVector.parse(reply).data.embedding);
      }
      if (body.image) {
        const { mime, data } = body.image;
        const reply = await post("embeddings/multimodal", {
          input: [{ type: "image_url", image_url: { url: `data:${mime};base64,${data}` } }],
        });
        vectors.push(arkVector.parse(reply).data.embedding);
      }
    } else {
      const { data } = batch.parse(
        await post("embeddings", { input: body.documents ? inputs : body.input }),
      );
      if (data.length !== inputs.length) throw new InvalidModelResponse();
      for (const { index, embedding } of data) {
        if (inputs.length === 1) vectors.push(embedding);
        else {
          if (index === undefined || index < 0 || index >= inputs.length || vectors[index])
            throw new InvalidModelResponse();
          vectors[index] = embedding;
        }
      }
    }
    return vectors.length > 1
      ? compareVectors(vectors)
      : { type: "embedding", embedding: vectors[0]! };
  }
  // Only project fields used by the console. Gateways may echo headers even in a successful reply.
  const clean = (text: string) =>
    target.apiKey ? text.replaceAll(target.apiKey, "[redacted]") : text;
  if (body.type === "asr") {
    const { mime, data } = body.audio;
    const format = {
      "audio/wav": "wav",
      "audio/mpeg": "mp3",
      "audio/mp4": "m4a",
      "audio/webm": "webm",
    }[mime];
    const path = "audio/transcriptions";
    let response: unknown;
    if (target.provider === "openrouter") {
      response = await post(path, { input_audio: { data, format } });
    } else {
      const form = new FormData();
      form.set("model", target.name);
      form.set("file", new Blob([Buffer.from(data, "base64")], { type: mime }), `audio.${format}`);
      response = await send(
        new Request(`${base}/${path}`, { method: "POST", headers, body: form }),
        1024 * 1024,
      );
    }
    return { type: "asr", text: clean(z.object({ text: z.string() }).parse(response).text) };
  }
  const { type, input } = body;
  const { systemPrompt, temperature, topP, maxTokens, reasoningEffort } =
    body.type === "chat" ? body : { maxTokens: 1024 };
  const parts = [];
  if (body.type === "vision") {
    const { mime, data } = body.image;
    parts.push(
      target.provider === "anthropic"
        ? { type: "image", source: { type: "base64", media_type: mime, data } }
        : { type: "image_url", image_url: { url: `data:${mime};base64,${data}` } },
    );
    if (input) parts.push({ type: "text", text: input });
  }
  const user = { role: "user", content: type === "vision" ? parts : input };
  const options = {
    temperature,
    top_p: topP,
  };
  if (target.provider === "anthropic") {
    const { content, usage } = message.parse(
      await post("messages", {
        ...options,
        max_tokens: mode === "probe" ? 64 : maxTokens,
        system: systemPrompt,
        messages: [user],
        ...(reasoningEffort && {
          thinking: { type: "adaptive" },
          output_config: { effort: reasoningEffort },
        }),
      }),
    );
    const text = content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    const reasoning = content
      .filter((b) => b.type === "thinking")
      .map((b) => b.thinking)
      .join("");
    return {
      type,
      text: clean(z.string().trim().min(1).parse(text)),
      reasoning: reasoning ? clean(reasoning) : undefined,
      inputTokens: usage?.input_tokens,
      outputTokens: usage?.output_tokens,
    };
  }
  const { choices, usage } = completion.parse(
    await post("chat/completions", {
      ...options,
      ...(mode === "debug" &&
        (target.provider === "openai"
          ? { max_completion_tokens: maxTokens }
          : { max_tokens: maxTokens })),
      reasoning_effort: reasoningEffort,
      messages: systemPrompt ? [{ role: "system", content: systemPrompt }, user] : [user],
    }),
  );
  const answer = choices[0]!.message;
  return {
    type,
    text: clean(answer.content),
    reasoning: answer.reasoning_content ? clean(answer.reasoning_content) : undefined,
    inputTokens: usage?.prompt_tokens,
    outputTokens: usage?.completion_tokens,
  };
}

export async function debugModel(
  target: Target,
  body: DebugBody,
  hosts: readonly string[],
  signal?: AbortSignal,
): Promise<DebugResult> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  try {
    const response = await invokeModel(target, body, hosts, signal, "debug");
    return { ok: true, response, elapsedMs: elapsed() };
  } catch (error) {
    // Do not expose upstream bodies, header validation errors or network destinations.
    const failure = { ok: false, elapsedMs: elapsed() } as const;
    if (error instanceof ModelHttpError)
      return { ...failure, error: "upstream", status: error.status };
    if (
      error instanceof InvalidModelResponse ||
      error instanceof z.ZodError ||
      error instanceof SyntaxError
    )
      return { ...failure, error: "invalidResponse" };
    if (error instanceof Error && error.name === "TimeoutError")
      return { ...failure, error: "timeout" };
    return { ...failure, error: "network" };
  }
}
