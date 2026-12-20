import { z } from "zod";

import { connectionBase, modelHeaders, modelRequest, type RemoteConnection } from "./connection";
import { directorySource, isModelTypeSupported, presetSupportsVision } from "./providers";
import type { AgentModelDiscovery, AgentModelDiscoveryBody } from "./schema";

type ModelType = AgentModelDiscoveryBody["type"];
type Candidate = AgentModelDiscovery["items"][number];
const id = z.string().trim().min(1).max(256);
const strings = z.array(z.string());
const modalities = z.object({
  input_modalities: strings.optional(),
  output_modalities: strings.optional(),
});
const entry = z.object({
  id,
  name: z.string().nullish(),
  display_name: z.string().nullish(),
  type: z.string().optional(),
  modalities: modalities.extend({ input: strings.optional() }).optional(),
  architecture: modalities.optional(),
  input_modalities: strings.optional(),
  supports_image_in: z.boolean().optional(),
  supported_surfaces: strings.optional(),
});
const directory = z.object({ data: z.array(entry) });
const anthropicPage = directory.extend({ has_more: z.boolean(), last_id: z.string().nullish() });
const googlePage = z.object({
  models: z.array(
    z.object({
      name: z.string().startsWith("models/"),
      displayName: z.string().optional(),
      supportedGenerationMethods: strings,
    }),
  ),
  nextPageToken: z.string().optional(),
});
const cloudflarePage = z.object({
  success: z.literal(true),
  result: z.array(
    z.object({ model_id: id, name: z.string().optional(), request_formats: strings.nullish() }),
  ),
  result_info: z.object({
    page: z.number().positive(),
    per_page: z.number().positive(),
    total_count: z.number().nonnegative(),
  }),
});
const bailianPage = z.object({
  success: z.literal(true),
  output: z.object({
    page_no: z.int().positive(),
    page_size: z.int().positive(),
    total: z.int().nonnegative(),
    models: z.array(z.object({ model: id, name: z.string(), capabilities: strings })),
  }),
});

const bailianCapabilities: Partial<Record<ModelType, string>> = {
  llm: "TG",
  embedding: "TR",
};
const routerOutputs: Record<ModelType, string> = {
  llm: "text",
  embedding: "embeddings",
  asr: "transcription",
  rerank: "rerank",
};
// 硅基流动的视觉理解也通过对话接口调用，image 分类只包含图片生成。
const siliconFlowSubtypes: Record<ModelType, string> = {
  llm: "chat",
  embedding: "embedding",
  asr: "speech-to-text",
  rerank: "reranker",
};
const vercelTypes: Record<ModelType, string> = {
  llm: "language",
  embedding: "embedding",
  asr: "transcription",
  rerank: "reranking",
};

// Only exclude capabilities the upstream actually describes. Many OpenAI-compatible
// servers return just an ID, which still needs a separate functional test.
function matches(provider: string, type: ModelType, model: z.output<typeof entry>) {
  if (provider === "ark") {
    const output = type === "embedding" ? "embedding" : "text";
    return (
      model.modalities?.input_modalities?.includes("text") !== false &&
      model.modalities?.output_modalities?.includes(output) !== false
    );
  }
  if (provider === "vercel") return model.type === vercelTypes[type];
  if (provider === "lovable") {
    return model.supported_surfaces?.includes(
      type === "embedding" ? "embeddings" : "chat-completions",
    );
  }
  if (provider === "llmgateway" || provider === "neon") {
    const outputs = model.architecture?.output_modalities;
    if (outputs)
      return type === "embedding"
        ? outputs.includes("embedding") || outputs.includes("embeddings")
        : outputs.includes("text");
  }
  return true;
}

function entrySupportsVision(provider: string, model: z.output<typeof entry>): boolean {
  if (provider === "moonshot" && typeof model.supports_image_in === "boolean") {
    return model.supports_image_in;
  }
  const inputs =
    model.modalities?.input ??
    model.modalities?.input_modalities ??
    model.architecture?.input_modalities ??
    model.input_modalities;
  if (inputs) return inputs.includes("image");
  return presetSupportsVision(provider, model.id);
}

export async function discoverModels(
  connection: RemoteConnection,
  type: ModelType,
  allowedHosts: readonly string[],
  signal?: AbortSignal,
): Promise<AgentModelDiscovery> {
  const { provider, apiKey } = connection;
  // Cloudflare's public catalog is outside the account-scoped inference API.
  const base =
    provider === "cloudflare"
      ? "https://api.cloudflare.com/client/v4/ai/catalog"
      : connectionBase(connection, allowedHosts);
  const source = directorySource(provider);
  const send = modelRequest(allowedHosts, signal);
  const items = new Map<string, Candidate>();
  const read = (url: URL, headers?: Headers | Record<string, string>) =>
    send(new Request(url, { headers }), 8 * 1024 * 1024);

  function add(name: string, label?: string | null, supportsVision?: boolean) {
    const displayName = label?.trim() ?? "";
    // Never let an upstream return a stored credential to the browser under a different field.
    if (source !== "public" && apiKey && (name.includes(apiKey) || displayName.includes(apiKey))) {
      throw new Error("Invalid model directory");
    }
    if (!items.has(name) && isModelTypeSupported(provider, type, name)) {
      items.set(name, {
        name,
        displayName: displayName.length <= 128 ? displayName : "",
        supportsVision:
          type === "llm" ? (supportsVision ?? presetSupportsVision(provider, name)) : false,
      });
    }
  }

  // Pagination tokens are query values on the validated origin, never next-page URLs.
  const cursors = new Set<string>();
  function advance(url: URL, param: string, token: string | null | undefined) {
    if (!token || cursors.has(token)) throw new Error("Invalid model directory cursor");
    cursors.add(token);
    url.searchParams.set(param, token);
  }

  if (provider === "cloudflare") {
    const url = new URL(base + "/models?modality=text-generation&per_page=100");
    for (;;) {
      const page = cloudflarePage.parse(await read(url));
      for (const model of page.result) {
        if (!model.request_formats || model.request_formats.includes("chat-completions"))
          add(model.model_id, model.name);
      }
      const info = page.result_info;
      if (info.page * info.per_page >= info.total_count) break;
      advance(url, "page", String(info.page + 1));
    }
  } else if (provider === "bailian") {
    // 百炼的模型目录走 DashScope 原生接口，推理使用同一域名下的 OpenAI 接口。
    const url = new URL("/api/v1/models?page_no=1", base);
    const capability = bailianCapabilities[type];
    if (!capability) throw new Error("Unsupported model type");
    url.searchParams.set("capabilities", capability);
    for (;;) {
      const { output } = bailianPage.parse(await read(url, modelHeaders(connection)));
      for (const model of output.models) {
        if (model.capabilities.includes(capability)) {
          add(model.model, model.name, model.capabilities.includes("VU"));
        }
      }
      if (output.page_no * output.page_size >= output.total) break;
      advance(url, "page_no", String(output.page_no + 1));
    }
  } else if (provider === "gemini") {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");
    const method = type === "embedding" ? "embedContent" : "generateContent";
    for (;;) {
      const page = googlePage.parse(await read(url, { "x-goog-api-key": apiKey! }));
      for (const model of page.models) {
        if (model.supportedGenerationMethods.includes(method))
          add(id.parse(model.name.slice("models/".length)), model.displayName);
      }
      if (!page.nextPageToken) break;
      advance(url, "pageToken", page.nextPageToken);
    }
  } else if (provider === "anthropic") {
    const url = new URL(base + "/models?limit=1000");
    for (;;) {
      const page = anthropicPage.parse(await read(url, modelHeaders(connection)));
      for (const model of page.data) add(model.id, model.display_name);
      if (!page.has_more) break;
      advance(url, "after_id", page.last_id);
    }
  } else {
    const url = new URL(provider === "openrouter" ? base + "/models/user" : base + "/models");
    if (provider === "openrouter") url.searchParams.set("output_modalities", routerOutputs[type]);
    if (provider === "siliconflow") url.searchParams.set("sub_type", siliconFlowSubtypes[type]);
    const page = directory.parse(
      await read(url, source === "public" ? undefined : modelHeaders(connection)),
    );
    for (const model of page.data) {
      if (matches(provider, type, model)) {
        add(
          model.id,
          model.display_name ?? model.name,
          type === "llm" ? entrySupportsVision(provider, model) : false,
        );
      }
    }
  }
  return { source, items: Array.from(items.values()) };
}
