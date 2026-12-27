import type { schema } from "@tenson/db";
import { modelProtocols } from "@tenson/shared";

import type { AgentModelScenes, ModelEfforts } from "./schema";

type Effort = NonNullable<NonNullable<AgentModelScenes["chat"]>["reasoningEffort"]>;

// The single-request test uses Chat Completions except for Anthropic Messages.
// Streaming tests use the levels keyed by their selected protocol.
// Only list distinct levels. Some providers silently map other values to these levels.
function completions(levels: Effort[], responses?: Effort[]): ModelEfforts {
  return { "chat-completions": levels, responses, debug: levels };
}

function both(levels: Effort[], chatCompletionsWithTools?: Effort[]): ModelEfforts {
  return { ...completions(levels, levels), chatCompletionsWithTools };
}

const supported = new Map<string, ModelEfforts>();

// A gateway may expose a different set of levels for the same upstream model.
// Match exact wire IDs, including the vendor prefix when the gateway requires it.
function register(provider: string, efforts: ModelEfforts, ...names: string[]) {
  for (const name of names) supported.set(provider + "/" + name, efforts);
}

const standard: Effort[] = ["low", "medium", "high"];
const extended: Effort[] = [...standard, "xhigh"];
const full: Effort[] = [...extended, "max"];
const lowHighMax: Effort[] = ["low", "high", "max"];

// https://developers.openai.com/api/docs/guides/reasoning
register("openai", both(standard), "o1", "o3", "o3-mini", "o4-mini");
register("openai", both(["minimal", ...standard]), "gpt-5", "gpt-5-mini", "gpt-5-nano");
register("openai", both(["none", ...standard]), "gpt-5.1");
register(
  "openai",
  both(["none", ...extended]),
  "gpt-5.2",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.5",
);
register("openai", both(["none", ...full]), "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra");
// Only the conversation sends tools. A model's default effort is not always valid there.
// https://developers.openai.com/api/docs/guides/deployment-checklist
register("openai", both(["none", ...full], ["none"]), "gpt-6-luna", "gpt-6-sol");
register("openai", both(["none", ...full], []), "gpt-6.1-terra");
register(
  "openai",
  both(full, []),
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.3-astra",
);
register("openai", { responses: ["high"] }, "gpt-5-pro");
register(
  "openai",
  { responses: ["medium", "high", "xhigh"] },
  "gpt-5.2-pro",
  "gpt-5.4-pro",
  "gpt-5.5-pro",
);
register("openai", { responses: standard }, "gpt-5-codex", "gpt-5.1-codex", "gpt-5.1-codex-mini");
register("openai", { responses: extended }, "gpt-5.2-codex", "gpt-5.3-codex");

// https://platform.claude.com/docs/en/build-with-claude/effort
register(
  "anthropic",
  { debug: full },
  "claude-fable-5-2",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-opus-4-7",
  "claude-opus-4-8",
);
register("anthropic", { debug: [...standard, "max"] }, "claude-opus-4-6", "claude-sonnet-4-6");

// https://ai.google.dev/gemini-api/docs/openai
register("gemini", completions(standard), "gemini-4-carbon");
register("gemini", completions(extended), "gemini-4-neon", "gemini-4-hydrogen");
register("gemini", completions(["minimal", ...extended]), "gemini-helium");
register(
  "gemini",
  completions(["minimal", ...standard]),
  "gemini-3-flash-preview",
  "gemini-3.1-flash-lite",
);
register("gemini", completions(["none", ...standard]), "gemini-2.5-flash", "gemini-2.5-flash-lite");
register("gemini", completions(standard), "gemini-2.5-pro");

// DeepSeek Chat uses a separate thinking toggle. Only Responses accepts effort "none".
// https://api-docs.deepseek.com/guides/thinking_mode/
register(
  "deepseek",
  completions(lowHighMax, ["none", ...lowHighMax]),
  "deepseek-flash",
  "deepseek-v4-pro",
  "deepseek-v4-flash",
  "deepseek-v4.1-flash",
);

// https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions
register("bailian", both(["none", "low", "high", "xhigh"]), "qwen4-max", "qwen4-35b-a3b");
register(
  "bailian",
  both(["none", "low", "medium", "xhigh"]),
  "qwen3.8-max",
  "qwen3.8-max-0902",
  "qwen3.8-flash",
  "qwen3.8-2.4t-a95b",
  "qwen3.8-27b",
);
register(
  "bailian",
  completions(["none", "low", "medium", "xhigh"]),
  "qwen3.6-flash",
  "qwen3.8-omni-flash",
);

// https://docs.volcengine.com/docs/ark/deep-thinking
register("ark", both(["none", ...lowHighMax]), "doubao-seed-2-2-turbo-261215");
register(
  "ark",
  both(["none", ...standard]),
  "doubao-seed-2-1-pro-260915",
  "doubao-seed-2-1-lite-260915",
  "doubao-seed-2-1-pro-260628",
  "doubao-seed-2-1-turbo-260628",
);

// https://docs.bigmodel.cn/cn/guide/capabilities/thinking-mode
register("zhipu", completions(lowHighMax), "glm-5.4", "glm-5.3", "glm-5.3-flashx", "glm-5.3-flash");
register("zhipu", completions(["none", "high", "max"]), "glm-5.2");

// https://platform.kimi.com/docs/api/chat
register(
  "moonshot",
  completions(lowHighMax),
  "kimi-k3.1-pro",
  "kimi-k3.1-pro-highspeed",
  "kimi-k3",
);

// https://docs.siliconflow.cn/docs/api/chat-completions-post
register(
  "siliconflow",
  completions(["high", "max"]),
  "Pro/deepseek-ai/DeepSeek-V4",
  "deepseek-ai/DeepSeek-V4-Flash",
  "Pro/zai-org/GLM-5.2",
);

// Ollama's Responses parser accepts fewer named efforts than Chat Completions.
// https://github.com/ollama/ollama/blob/main/openai/responses.go
register(
  "ollama",
  completions(["none", "low", "medium", "xhigh"], ["none", "low", "medium"]),
  "qwen3.8",
  "qwen3.8:latest",
  "qwen3.8:27b",
);
register("ollama", both(standard), "gpt-oss", "gpt-oss:latest", "gpt-oss:20b", "gpt-oss:120b");

// These gateway catalogs publish supported_efforts and reasoning_options respectively.
// https://openrouter.ai/api/v1/models and https://ai-gateway.vercel.sh/v1/models
for (const provider of ["openrouter", "vercel"]) {
  register(
    provider,
    both(full),
    "openai/gpt-6.3-astra",
    "anthropic/claude-fable-5.2",
    "anthropic/claude-sonnet-5.5",
  );
  register(provider, both(standard), "google/gemini-4-carbon");
  register(provider, both(extended), "google/gemini-4-neon");
  register(provider, both(["minimal", ...extended]), "google/gemini-helium");
}

// https://developers.cloudflare.com/ai/models/openai/gpt-6.3-astra/
register("cloudflare", both(full), "openai/gpt-6.3-astra");

// https://api.llmgateway.io/v1/models exposes reasoning_efforts per provider route.
register("llmgateway", both(full), "gpt-6.3-astra", "claude-fable-5-2", "claude-sonnet-5-5");
register("llmgateway", both(["medium", "high"]), "gemini-4-carbon");
register("llmgateway", both(extended), "gemini-4-neon");
register("llmgateway", both(["minimal", ...extended]), "gemini-helium");

export function overrideEfforts(
  provider: string,
  override?: readonly string[] | null,
): ModelEfforts | undefined {
  if (!override?.length) return undefined;
  const levels = override as Effort[];
  const protocols = modelProtocols(provider);
  const result: ModelEfforts = { debug: levels };
  for (const protocol of protocols) {
    result[protocol] = levels;
  }
  return result;
}

export function assignmentEfforts(
  provider: string,
  name: string,
  override?: readonly string[] | null,
) {
  const custom = overrideEfforts(provider, override);
  if (custom) return custom;
  const levels = modelEfforts(provider, name);
  if (provider === "anthropic" && levels) return { ...levels, anthropic: levels.debug };
  if (provider === "gemini" && levels) return { ...levels, gemini: levels["chat-completions"] };
  return levels;
}

export function modelEfforts(provider: string, name: string) {
  return supported.get(provider + "/" + name);
}

type Selection = Pick<
  typeof schema.agentModelAssignments.$inferSelect,
  "slot" | "api" | "reasoningEffort"
>;

export type AgentModelApi = (typeof schema.agentModelApis)[number];

function preferredApi(
  provider: string,
  name: string,
  defaultApi: AgentModelApi,
  override?: readonly string[] | null,
): AgentModelApi {
  if (provider === "anthropic" || provider === "gemini") return provider;
  if (!modelProtocols(provider).includes(defaultApi)) defaultApi = "chat-completions";
  const efforts = overrideEfforts(provider, override) ?? modelEfforts(provider, name);
  if (!efforts) return defaultApi;
  if (defaultApi === "chat-completions") {
    if (
      (efforts.chatCompletionsWithTools?.length === 0 || !efforts["chat-completions"]?.length) &&
      efforts.responses?.length
    ) {
      return "responses";
    }
    return "chat-completions";
  }
  if (!efforts.responses?.length && efforts["chat-completions"]?.length) {
    return "chat-completions";
  }
  return "responses";
}

export function sessionModelApi(
  provider: string,
  name: string,
  modelId: string,
  base: { modelId: string; api: AgentModelApi },
  override?: readonly string[] | null,
  modelApi?: AgentModelApi | null,
) {
  if (modelId === base.modelId) return base.api;
  if (modelApi && modelProtocols(provider).includes(modelApi)) return modelApi;
  return preferredApi(provider, name, base.api, override);
}

export function effortOptions(
  provider: string,
  name: string,
  slot: Selection["slot"],
  api: AgentModelApi,
  override?: readonly string[] | null,
) {
  const efforts = assignmentEfforts(provider, name, override);
  const toolLevels =
    slot === "chat" && api === "chat-completions" ? efforts?.chatCompletionsWithTools : undefined;
  const levels = toolLevels ?? efforts?.[api];
  return levels && { levels, required: toolLevels !== undefined };
}

export function supportsAssignmentEffort(
  provider: string,
  name: string,
  { slot, api, reasoningEffort }: Selection,
  override?: readonly string[] | null,
) {
  if (!api) return true;
  if (!modelProtocols(provider).includes(api)) return false;
  const options = effortOptions(provider, name, slot, api, override);
  return reasoningEffort === null
    ? !options?.required
    : options?.levels.includes(reasoningEffort) === true;
}

// Automatic candidates never inherit the primary's effort. Unlike a session override,
// they cannot ask the user for a required Chat Completions effort.
export function automaticCandidate(
  provider: string,
  name: string,
  slot: Selection["slot"],
  defaultApi: AgentModelApi,
  override?: readonly string[] | null,
) {
  const api = preferredApi(provider, name, defaultApi, override);
  const required = effortOptions(provider, name, slot, api, override)?.required;
  return { api: required ? ("responses" as const) : api, reasoningEffort: null };
}
