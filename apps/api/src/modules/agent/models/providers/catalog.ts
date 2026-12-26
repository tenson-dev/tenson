import type { z } from "zod";

import type { modelList } from "../schema";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

type Provider = z.output<typeof modelList>["providers"][number];
type ModelType = Provider["types"][number];
type PresetSpec = ModelType | { type: "llm"; supportsVision: true };

const vision: PresetSpec = { type: "llm", supportsVision: true };

export function directorySource(provider: string): Provider["directorySource"] {
  if (provider === "cloudflare" || provider === "vercel" || provider === "lovable") return "public";
  if (provider === "custom" || provider === "ollama") return "server";
  return "account";
}

// Catalog budgets are deployment defaults. Gateways share the underlying model family.
function presetWindow(provider: string, name: string) {
  if (provider === "ollama") return 32_768;
  const model = name.split("/").at(-1)!;
  if (model.startsWith("gemini-")) return 1_048_576;
  if (model.startsWith("claude-")) return 200_000;
  return 128_000;
}

export function modelContextWindow(provider: string, name: string) {
  return providers
    .find((entry) => entry.id === provider)
    ?.models.find((entry) => entry.name === name)?.contextWindow;
}

function preset(id: string, baseUrl: string, catalog: Record<string, PresetSpec>): Provider {
  const models = Object.entries(catalog).map(([name, spec]) => {
    const type = typeof spec === "string" ? spec : spec.type;
    return {
      name,
      type,
      supportsVision: typeof spec !== "string" && spec.supportsVision,
      ...(type === "llm" && { contextWindow: presetWindow(id, name) }),
    };
  });
  const types = Array.from(new Set(models.map((model) => model.type)));
  return { id, baseUrl, types, models, directorySource: directorySource(id) };
}

export const providers: Provider[] = [
  preset("openai", "https://api.openai.com/v1", {
    "gpt-6.3-astra": vision,
    "gpt-6.2-sol": vision,
    "gpt-6.1-terra": vision,
    "gpt-6-luna": vision,
    "text-embedding-3-small": "embedding",
    "gpt-transcribe": "asr",
  }),
  preset("anthropic", "https://api.anthropic.com/v1", {
    "claude-fable-5-2": vision,
    "claude-opus-5-5": vision,
    "claude-sonnet-5-5": vision,
    "claude-haiku-5-5": vision,
  }),
  preset("gemini", "https://generativelanguage.googleapis.com/v1beta/openai", {
    "gemini-4-carbon": vision,
    "gemini-4-neon": vision,
    "gemini-helium": vision,
    "gemini-embedding-2": "embedding",
  }),
  preset("deepseek", "https://api.deepseek.com", {
    "deepseek-flash": vision,
    "deepseek-v4-pro": "llm",
  }),
  preset("bailian", "https://dashscope.aliyuncs.com/compatible-mode/v1", {
    "qwen4-max": vision,
    "qwen3.7-plus": vision,
    "qwen3.8-flash": "llm",
    "text-embedding-v4": "embedding",
  }),
  preset("ark", "https://ark.cn-beijing.volces.com/api/v3", {
    "doubao-seed-2-2-turbo-261215": vision,
    "doubao-seed-2-1-pro-260915": vision,
    "doubao-seed-2-1-lite-260915": vision,
    "doubao-embedding-vision-251215": "embedding",
  }),
  preset("zhipu", "https://open.bigmodel.cn/api/paas/v4", {
    "glm-5.4": vision,
    "glm-5.3-flashx": vision,
    "glm-5.3-flash": vision,
    "embedding-3": "embedding",
    rerank: "rerank",
    "glm-asr-2512": "asr",
  }),
  preset("moonshot", "https://api.moonshot.cn/v1", {
    "kimi-k3.1-pro": vision,
    "kimi-k3.1-pro-highspeed": vision,
    "kimi-k3": vision,
  }),
  preset("siliconflow", "https://api.siliconflow.cn/v1", {
    "Qwen/Qwen3.8-27B": vision,
    "zai-org/GLM-5.3-Flash": vision,
    "Qwen/Qwen3-Embedding-8B": "embedding",
    "BAAI/bge-reranker-v2-m3": "rerank",
    "FunAudioLLM/SenseVoiceSmall": "asr",
  }),
  preset("openrouter", "https://openrouter.ai/api/v1", {
    "openai/gpt-6.3-astra": vision,
    "google/gemini-4-carbon": vision,
    "google/gemini-4-neon": vision,
    "google/gemini-helium": vision,
    "anthropic/claude-fable-5.2": vision,
    "anthropic/claude-sonnet-5.5": vision,
    "openai/text-embedding-3-small": "embedding",
    "openai/gpt-transcribe": "asr",
    "cohere/rerank-5-pro": "rerank",
  }),
  preset("vercel", "https://ai-gateway.vercel.sh/v1", {
    "openai/gpt-6.3-astra": vision,
    "google/gemini-4-carbon": vision,
    "google/gemini-4-neon": vision,
    "google/gemini-helium": vision,
    "anthropic/claude-fable-5.2": vision,
    "anthropic/claude-sonnet-5.5": vision,
    "openai/text-embedding-3-small": "embedding",
    "cohere/rerank-v5-pro": "rerank",
  }),
  preset("cloudflare", "https://api.cloudflare.com/client/v4/accounts", {
    "openai/gpt-6.3-astra": vision,
    "google/gemini-4-carbon": vision,
    "google/gemini-4-neon": vision,
    "anthropic/claude-sonnet-5.5": vision,
  }),
  preset("lovable", "https://ai.gateway.lovable.dev/v1", {
    "google/gemini-4-carbon": vision,
    "google/gemini-4-neon": vision,
    "openai/gpt-6.3-astra": vision,
    "google/gemini-embedding-2": "embedding",
  }),
  preset("llmgateway", "https://api.llmgateway.io/v1", {
    "gpt-6.3-astra": vision,
    "gemini-4-carbon": vision,
    "gemini-4-neon": vision,
    "gemini-helium": vision,
    "claude-fable-5-2": vision,
    "claude-sonnet-5-5": vision,
    "text-embedding-3-small": "embedding",
  }),
  preset("neon", "", {
    "gpt-6-astra": vision,
    "gemini-4-carbon": vision,
    "gemini-4-neon": vision,
    "claude-sonnet-5-5": vision,
    "gpt-oss-120b": "llm",
    "qwen3-embedding-0-6b": "embedding",
  }),
  {
    id: "custom",
    directorySource: directorySource("custom"),
    baseUrl: "",
    types: ["llm", "embedding", "rerank", "asr"],
    models: [],
  },
  preset("ollama", DEFAULT_OLLAMA_BASE_URL + "/v1", {
    gemma4: vision,
    "qwen3.8": vision,
    embeddinggemma: "embedding",
  }),
];

export function isModelTypeSupported(provider: string, type: string, name?: string): boolean {
  const selected = providers.find(({ id }) => id === provider);
  if (!selected) return false;
  // Manually entered model IDs may be newer than this catalog, but still need a supported protocol.
  const model = selected.models.find((entry) => entry.name === name);
  return model ? model.type === type : selected.types.some((value) => value === type);
}

export function presetSupportsVision(provider: string, name: string): boolean {
  const model = providers
    .find(({ id }) => id === provider)
    ?.models.find((entry) => entry.name === name);
  return model?.type === "llm" && model.supportsVision;
}
