import type { z } from "zod";

import type { modelList } from "./schema";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

type Provider = z.output<typeof modelList>["providers"][number];

export function directorySource(provider: string): Provider["directorySource"] {
  if (provider === "cloudflare" || provider === "vercel" || provider === "lovable") return "public";
  if (provider === "custom" || provider === "ollama") return "server";
  return "account";
}

function preset(id: string, baseUrl: string, catalog: Record<string, Provider["types"]>): Provider {
  const models = Object.entries(catalog).map(([name, types]) => ({ name, types }));
  const types = Array.from(new Set(models.flatMap((model) => model.types)));
  return { id, baseUrl, types, models, directorySource: directorySource(id) };
}

export const providers: Provider[] = [
  preset("openai", "https://api.openai.com/v1", {
    "gpt-6.3-astra": ["chat", "vision"],
    "gpt-6.2-sol": ["chat", "vision"],
    "gpt-6.1-terra": ["chat", "vision"],
    "gpt-6-luna": ["chat", "vision"],
    "text-embedding-3-small": ["embedding"],
    "gpt-transcribe": ["asr"],
  }),
  preset("anthropic", "https://api.anthropic.com/v1", {
    "claude-fable-5-2": ["chat", "vision"],
    "claude-opus-5-5": ["chat", "vision"],
    "claude-sonnet-5-5": ["chat", "vision"],
    "claude-haiku-5-5": ["chat", "vision"],
  }),
  preset("gemini", "https://generativelanguage.googleapis.com/v1beta/openai", {
    "gemini-4-carbon": ["chat", "vision"],
    "gemini-4-neon": ["chat", "vision"],
    "gemini-helium": ["chat", "vision"],
    "gemini-embedding-2": ["embedding"],
  }),
  preset("deepseek", "https://api.deepseek.com", {
    "deepseek-flash": ["chat", "vision"],
    "deepseek-v4-pro": ["chat"],
  }),
  preset("bailian", "https://dashscope.aliyuncs.com/compatible-mode/v1", {
    "qwen4-max": ["chat", "vision"],
    "qwen3.7-plus": ["chat", "vision"],
    "qwen3.8-flash": ["chat"],
    "text-embedding-v4": ["embedding"],
  }),
  preset("ark", "https://ark.cn-beijing.volces.com/api/v3", {
    "doubao-seed-2-2-turbo-261215": ["chat", "vision"],
    "doubao-seed-2-1-pro-260915": ["chat", "vision"],
    "doubao-seed-2-1-lite-260915": ["chat", "vision"],
    "doubao-embedding-vision-251215": ["embedding"],
  }),
  preset("zhipu", "https://open.bigmodel.cn/api/paas/v4", {
    "glm-5.4": ["chat", "vision"],
    "glm-5.3-flashx": ["chat", "vision"],
    "glm-5.3-flash": ["chat", "vision"],
    "embedding-3": ["embedding"],
    rerank: ["rerank"],
    "glm-asr-2512": ["asr"],
  }),
  preset("moonshot", "https://api.moonshot.cn/v1", {
    "kimi-k3.1-pro": ["chat", "vision"],
    "kimi-k3.1-pro-highspeed": ["chat", "vision"],
    "kimi-k3": ["chat", "vision"],
  }),
  preset("siliconflow", "https://api.siliconflow.cn/v1", {
    "Qwen/Qwen3.8-27B": ["chat", "vision"],
    "zai-org/GLM-5.3-Flash": ["chat", "vision"],
    "Qwen/Qwen3-Embedding-8B": ["embedding"],
    "BAAI/bge-reranker-v2-m3": ["rerank"],
    "FunAudioLLM/SenseVoiceSmall": ["asr"],
  }),
  preset("openrouter", "https://openrouter.ai/api/v1", {
    "openai/gpt-6.3-astra": ["chat", "vision"],
    "google/gemini-4-carbon": ["chat", "vision"],
    "google/gemini-4-neon": ["chat", "vision"],
    "google/gemini-helium": ["chat", "vision"],
    "anthropic/claude-fable-5.2": ["chat", "vision"],
    "anthropic/claude-sonnet-5.5": ["chat", "vision"],
    "openai/text-embedding-3-small": ["embedding"],
    "openai/gpt-transcribe": ["asr"],
    "cohere/rerank-5-pro": ["rerank"],
  }),
  preset("vercel", "https://ai-gateway.vercel.sh/v1", {
    "openai/gpt-6.3-astra": ["chat", "vision"],
    "google/gemini-4-carbon": ["chat", "vision"],
    "google/gemini-4-neon": ["chat", "vision"],
    "google/gemini-helium": ["chat", "vision"],
    "anthropic/claude-fable-5.2": ["chat", "vision"],
    "anthropic/claude-sonnet-5.5": ["chat", "vision"],
    "openai/text-embedding-3-small": ["embedding"],
    "cohere/rerank-v5-pro": ["rerank"],
  }),
  preset("cloudflare", "https://api.cloudflare.com/client/v4/accounts", {
    "openai/gpt-6.3-astra": ["chat", "vision"],
    "google/gemini-4-carbon": ["chat", "vision"],
    "google/gemini-4-neon": ["chat", "vision"],
    "anthropic/claude-sonnet-5.5": ["chat", "vision"],
  }),
  preset("lovable", "https://ai.gateway.lovable.dev/v1", {
    "google/gemini-4-carbon": ["chat", "vision"],
    "google/gemini-4-neon": ["chat", "vision"],
    "openai/gpt-6.3-astra": ["chat", "vision"],
    "google/gemini-embedding-2": ["embedding"],
  }),
  preset("llmgateway", "https://api.llmgateway.io/v1", {
    "gpt-6.3-astra": ["chat", "vision"],
    "gemini-4-carbon": ["chat", "vision"],
    "gemini-4-neon": ["chat", "vision"],
    "gemini-helium": ["chat", "vision"],
    "claude-fable-5-2": ["chat", "vision"],
    "claude-sonnet-5-5": ["chat", "vision"],
    "text-embedding-3-small": ["embedding"],
  }),
  preset("neon", "", {
    "gpt-6-astra": ["chat", "vision"],
    "gemini-4-carbon": ["chat", "vision"],
    "gemini-4-neon": ["chat", "vision"],
    "claude-sonnet-5-5": ["chat", "vision"],
    "gpt-oss-120b": ["chat"],
    "qwen3-embedding-0-6b": ["embedding"],
  }),
  {
    id: "custom",
    directorySource: directorySource("custom"),
    baseUrl: "",
    types: ["chat", "vision", "embedding", "rerank", "asr"],
    models: [],
  },
  preset("ollama", DEFAULT_OLLAMA_BASE_URL + "/v1", {
    gemma4: ["chat", "vision"],
    "qwen3.8": ["chat", "vision"],
    embeddinggemma: ["embedding"],
  }),
];

export function isModelTypeSupported(provider: string, type: string, name?: string): boolean {
  const selected = providers.find(({ id }) => id === provider);
  if (!selected) return false;
  // Manually entered model IDs may be newer than this catalog, but still need a supported protocol.
  const model = selected.models.find((entry) => entry.name === name);
  return (model ?? selected).types.some((value) => value === type);
}
