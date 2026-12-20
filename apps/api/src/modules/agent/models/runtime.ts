import {
  ChatRejected,
  createMemoryModels,
  createOpenaiChat,
  OPENAI_CHAT_MODELS,
  type AgentModelOverride,
  type AttachmentInputs,
  openaiCompatibleText,
  type AgentMeter,
  type AnyTextAdapter,
  type MemoryModels,
  type ResolvedAgentModel,
} from "@tenson/agent/server";
import { schema } from "@tenson/db";
import { allowSessionModelOverrideSetting } from "@tenson/shared/settings";
import { and, eq, inArray, or } from "drizzle-orm";

import type { ApiRuntime } from "../../../lib/runtime";
import { createSafeNetworkFetch } from "../../../lib/ssrf";
import { resolveStrictSetting, type SettingsReader } from "../../settings/reader";
import { connectionBase, modelAccess, modelHeaders, type RemoteConnection } from "./connection";
import { resolveOverrideChatApi, supportsAssignmentEffort } from "./reasoning";
import { supportsScene } from "./scenes";
import type { AgentModelScenes } from "./schema";
import { activeModelTarget, modelTarget } from "./target";
import { transcriptionProtocol } from "./transcription";

const {
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
type Slot = (typeof assignments.$inferSelect)["slot"];
export type AgentAdapters = {
  evaluationSampleRate: number;
  adapter: AnyTextAdapter;
  attachmentInputs?: AttachmentInputs;
  memoryModels?: MemoryModels;
  resolvedModel?: ResolvedAgentModel;
};
type ChatConfig = AgentModelScenes["chat"] | null;
export interface AgentModelSource {
  loadAttachmentInputs: (
    override?: AgentModelOverride,
    config?: ChatConfig,
  ) => Promise<AttachmentInputs>;
  loadRunModels(
    agentId: string,
    meter?: AgentMeter,
    modelOverride?: AgentModelOverride,
    config?: ChatConfig,
  ): Promise<AgentAdapters>;
  loadEvaluationModel(): Promise<AnyTextAdapter>;
}

export function clientOptions(
  target: RemoteConnection,
  allowedHosts: readonly string[],
  verifyTarget: () => Promise<void>,
) {
  const baseURL = connectionBase(target, allowedHosts);
  const send = createSafeNetworkFetch({ allowedHosts });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(baseURL + "/")) throw new Error("Invalid model destination");
    await verifyTarget();
    request.headers.delete("authorization");
    modelHeaders(target).forEach((value, key) => request.headers.set(key, value));
    const response = await send(request);
    if (response.ok) return response;
    // Do not expose a gateway error body to the SDK's stream or logs. It can echo credentials.
    await response.body?.cancel();
    return new Response(null, { status: response.status });
  };
  // The SDK requires a non-empty key even for Ollama. Only the transport above
  // handles real credentials, after checking the destination.
  return { baseURL, apiKey: "managed", fetch };
}

type LanguageOptions = Omit<AgentModelScenes["chat"], "modelId"> & {
  model: string;
  baseURL: string;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
};
export function agentAdapter({ model, api, reasoningEffort, ...client }: LanguageOptions) {
  const defaultModelOptions = reasoningEffort
    ? api === "responses"
      ? { reasoning: { effort: reasoningEffort } }
      : { reasoning_effort: reasoningEffort }
    : undefined;
  return openaiCompatibleText(model, { ...client, api, defaultModelOptions });
}

type OpenAiModel = (typeof OPENAI_CHAT_MODELS)[number];

function modelMedia(
  provider: string,
  name: string,
  api: AgentModelScenes["chat"]["api"],
  supportsVision: boolean,
): {
  image?: boolean;
  native?: OpenAiModel;
} {
  if (!supportsVision) return {};
  if (provider === "openai") {
    // Native PDF upload requires exact SDK metadata and a Responses adapter that can consume Files IDs.
    const model = OPENAI_CHAT_MODELS.find((id) => id === name);
    const adapter = model ? createOpenaiChat(model, "managed") : undefined;
    const inputs: readonly string[] | undefined = adapter?.inputModalities;
    const native =
      api === "responses" &&
      inputs?.includes("image") &&
      inputs.includes("document") &&
      adapter?.supportsFileSources;
    return { image: true, native: native ? model : undefined };
  }
  return { image: true };
}

function nativeResponses(
  model: OpenAiModel,
  { baseURL, apiKey, fetch, reasoningEffort }: LanguageOptions,
): AnyTextAdapter {
  return createOpenaiChat(model, apiKey, {
    baseURL,
    fetch,
    maxRetries: 0,
    logLevel: "off",
    project: null,
    organization: null,
    defaultModelOptions: {
      store: false,
      ...(reasoningEffort && { reasoning: { effort: reasoningEffort } }),
    },
  });
}

export async function assertModelOverrideAllowed(
  settings: SettingsReader,
  override?: AgentModelOverride,
) {
  if (override && !(await resolveStrictSetting(settings, allowSessionModelOverrideSetting))) {
    throw new ChatRejected(403, { reasonCode: "MODEL_OVERRIDE_DISABLED" });
  }
}

export function createAgentModelSource(
  { db, fieldCryptoKeyRing }: Pick<ApiRuntime, "db" | "fieldCryptoKeyRing">,
  allowedHosts?: readonly string[],
  ollamaBaseUrl?: string,
  storagePublicEndpoint?: string,
): AgentModelSource {
  const { remote, hostsFor } = modelAccess(fieldCryptoKeyRing, allowedHosts, ollamaBaseUrl);
  async function load(slots: Slot[], override?: AgentModelOverride, config?: ChatConfig) {
    // Resolve a complete run from one database snapshot. A switch or key rotation
    // affects the next run without changing the destination mid-conversation.
    const rows = await db
      .select({
        assignment: assignments,
        modelId: models.id,
        name: models.name,
        type: models.type,
        supportsVision: models.supportsVision,
        connection: connections,
      })
      .from(models)
      .innerJoin(connections, eq(models.connectionId, connections.id))
      // An override may have no assignment. Read it alongside the slots so both
      // preflight and execution derive their media plan from one selection.
      .leftJoin(assignments, eq(assignments.modelId, models.id))
      .where(
        and(
          eq(models.enabled, true),
          or(
            inArray(assignments.slot, slots),
            config ? eq(models.id, config.modelId) : undefined,
            override?.modelId ? eq(models.id, override.modelId) : undefined,
          ),
        ),
      );
    const bySlot = new Map(
      rows.flatMap(({ assignment, ...row }) =>
        assignment ? [[assignment.slot, { ...row, assignment }] as const] : [],
      ),
    );
    // A definition selects the chat assignment before the optional User override.
    // Both attachment preflight and inference must use the same protocol and effort.
    if (config) {
      const target = rows.find((row) => row.modelId === config.modelId);
      if (
        !target ||
        target.type !== "llm" ||
        !supportsScene(target.connection.provider, target.type, target.name)
      )
        throw new ChatRejected(400, { reasonCode: "MODEL_OVERRIDE_INVALID" });
      bySlot.set("chat", {
        ...target,
        assignment: { ...config, slot: "chat", samplePercent: null },
      });
    }
    if (override) {
      const base = bySlot.get("chat")?.assignment;
      const target = rows.find((row) => row.modelId === (override.modelId ?? base?.modelId));
      if (
        !base?.api ||
        !target ||
        target.type !== "llm" ||
        !supportsScene(target.connection.provider, target.type, target.name)
      ) {
        throw new ChatRejected(400, { reasonCode: "MODEL_OVERRIDE_INVALID" });
      }
      const isDefault = target.modelId === base.modelId;
      const assignment = {
        ...base,
        modelId: target.modelId,
        api: isDefault
          ? base.api
          : resolveOverrideChatApi(target.connection.provider, target.name, base.api),
        // Omitting effort inherits only the default model's own setting. Explicit null clears it.
        reasoningEffort:
          override.reasoningEffort !== undefined
            ? override.reasoningEffort
            : isDefault
              ? base.reasoningEffort
              : null,
      };
      bySlot.set("chat", { ...target, assignment });
    }
    // The adapter and attachment plan must agree on the effective chat assignment.
    const chat = bySlot.get("chat");
    const chatSupportsEffort =
      chat && supportsAssignmentEffort(chat.connection.provider, chat.name, chat.assignment);
    if (override && !chatSupportsEffort) {
      throw new ChatRejected(400, { reasonCode: "REASONING_EFFORT_UNSUPPORTED" });
    }
    function selected(slot: Exclude<Slot, "attachmentTranscription">) {
      const row = bySlot.get(slot);
      if (!row) throw new Error("Agent models have not been configured");
      const { name, assignment, connection } = row;
      const { api, reasoningEffort } = assignment;
      // A catalog revision can invalidate an earlier assignment between deployments.
      const supported =
        slot === "chat"
          ? chatSupportsEffort
          : supportsAssignmentEffort(connection.provider, name, assignment);
      if (!supported) {
        throw new Error("The assigned model no longer supports its reasoning effort");
      }
      const target = remote(connection);
      const selectedTarget = modelTarget(row);
      return {
        model: name,
        ...clientOptions(target, hostsFor(target), async () => {
          const [active] = await activeModelTarget(db, selectedTarget, row.type);
          if (!active) throw new Error("The assigned model is no longer available");
        }),
        api: api!,
        reasoningEffort,
      };
    }
    // Only the Worker needs the transcription credential. A missing assignment
    // must never make conversation or memory depend on a speech service.
    const speech = bySlot.get("attachmentTranscription");
    const attachmentInputs: AttachmentInputs = {};
    if (speech?.type === "asr" && transcriptionProtocol(speech.connection.provider, speech.name)) {
      attachmentInputs.transcription = modelTarget(speech);
    }
    let native: OpenAiModel | undefined;
    if (chat?.type === "llm" && chat.assignment.api && chatSupportsEffort) {
      const media = modelMedia(
        chat.connection.provider,
        chat.name,
        chat.assignment.api,
        chat.supportsVision,
      );
      if (media.image) {
        const target = remote(chat.connection, false);
        connectionBase(target, hostsFor(target));
        // The internal storage address may only be reachable from the API.
        attachmentInputs.image = storagePublicEndpoint ? "url" : "data";
        if (media.native && chat.connection.apiKeyEncrypted) {
          native = media.native;
          attachmentInputs.pdf = { transport: "file", ...modelTarget(chat) };
        }
      }
    }
    return {
      selected,
      hasSlot: (slot: Slot) => bySlot.has(slot),
      attachmentInputs,
      native,
      chat,
      evaluation: bySlot.get("evaluation"),
    };
  }
  return {
    async loadAttachmentInputs(override, config) {
      return (await load(["chat", "attachmentTranscription"], override, config)).attachmentInputs;
    },
    async loadRunModels(agentId, meter, modelOverride, config) {
      const {
        selected,
        hasSlot,
        attachmentInputs,
        native,
        chat: chatRow,
        evaluation,
      } = await load(
        ["evaluation", "chat", "memory", "memoryEmbedding", "attachmentTranscription"],
        modelOverride,
        config,
      );
      if (!chatRow) throw new Error("Agent models have not been configured");
      const chat = selected("chat");
      const resolvedModel: ResolvedAgentModel = {
        modelId: chatRow.modelId,
        modelName: chatRow.name,
        reasoningEffort: chat.reasoningEffort,
        ...(modelOverride && { overridden: true }),
      };

      let memoryModels: MemoryModels | undefined;
      if (hasSlot("memory") && hasSlot("memoryEmbedding")) {
        const { model, baseURL, apiKey, fetch } = selected("memoryEmbedding");
        memoryModels = createMemoryModels(
          agentAdapter(selected("memory")),
          { model, baseURL, apiKey, fetch },
          agentId,
          meter,
        );
      }
      return {
        adapter: native ? nativeResponses(native, chat) : agentAdapter(chat),
        // Pin the sampling decision to this run without requiring a working judge for chat.
        evaluationSampleRate: (evaluation?.assignment.samplePercent ?? 0) / 100,
        attachmentInputs,
        memoryModels,
        resolvedModel,
      };
    },
    async loadEvaluationModel() {
      const { selected } = await load(["evaluation"]);
      return agentAdapter(selected("evaluation"));
    },
  };
}
