import {
  AiAudioIcon,
  AiBrain01Icon,
  Layers01Icon,
  Sorting01Icon,
} from "@hugeicons/core-free-icons";
import type { ApiComponents } from "@tenson/api-client";
import { useTranslations } from "use-intl";

export type AgentModel = ApiComponents["schemas"]["AgentModel"];
export type ModelCatalog = ApiComponents["schemas"]["AgentModelList"];
export type ModelConnection = ApiComponents["schemas"]["AgentModelConnection"];

export type ConnectedModel = { model: AgentModel; connection: ModelConnection };

type ReasoningEffort = NonNullable<ModelCatalog["reasoningEfforts"][string]["debug"]>[number];

export function useEffortOptions() {
  const t = useTranslations("agent.models.debug");
  return (levels?: ReasoningEffort[], required = false) => {
    if (!levels?.length) return [];
    const choices: (ReasoningEffort | "default")[] = required ? levels : ["default", ...levels];
    return choices.map((value) => ({ value, label: t(value) }));
  };
}

export const typeIcons = {
  llm: AiBrain01Icon,
  embedding: Layers01Icon,
  rerank: Sorting01Icon,
  asr: AiAudioIcon,
};

export const typeStyles = {
  llm: "bg-blue-500/10 text-blue-600 ring-1 ring-blue-500/15 ring-inset dark:text-blue-400 dark:ring-blue-400/20",
  embedding:
    "bg-violet-500/10 text-violet-600 ring-1 ring-violet-500/15 ring-inset dark:text-violet-400 dark:ring-violet-400/20",
  rerank:
    "bg-amber-500/10 text-amber-600 ring-1 ring-amber-500/15 ring-inset dark:text-amber-400 dark:ring-amber-400/20",
  asr: "bg-emerald-500/10 text-emerald-600 ring-1 ring-emerald-500/15 ring-inset dark:text-emerald-400 dark:ring-emerald-400/20",
};

export const modelTypes = [
  "llm",
  "embedding",
  "rerank",
  "asr",
] as const satisfies readonly AgentModel["type"][];

// 改绑和删除都可能释放原连接，判断时需包含当前筛选未显示的模型。
export function lastConnectionName(catalog: ModelCatalog, model: AgentModel) {
  if (
    catalog.items.some((item) => item.id !== model.id && item.connectionId === model.connectionId)
  )
    return;
  return catalog.connections.find((item) => item.id === model.connectionId)?.name;
}

const providerNames = new Map([
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
  ["gemini", "Google Gemini"],
  ["deepseek", "DeepSeek"],
  ["openrouter", "OpenRouter"],
  ["vercel", "Vercel AI Gateway"],
  ["cloudflare", "Cloudflare AI Gateway"],
  ["lovable", "Lovable AI Gateway"],
  ["llmgateway", "LLM Gateway"],
  ["neon", "Neon AI Gateway"],
  ["ollama", "Ollama"],
]);

export function useProviderName() {
  const t = useTranslations("agent.models");
  return (id: string) => {
    switch (id) {
      case "bailian":
      case "ark":
      case "zhipu":
      case "moonshot":
      case "siliconflow":
      case "custom":
        return t(id);
      default:
        return providerNames.get(id) ?? id;
    }
  };
}
