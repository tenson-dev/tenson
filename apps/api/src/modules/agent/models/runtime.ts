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
import { and, eq, inArray } from "drizzle-orm";

import type { ApiRuntime } from "../../../lib/runtime";
import { createSafeNetworkFetch } from "../../../lib/ssrf";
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
export interface AgentModelSource {
  loadAttachmentInputs: () => Promise<AttachmentInputs>;
  loadRunModels(
    agentId: string,
    meter?: AgentMeter,
    modelOverride?: AgentModelOverride,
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

export function createAgentModelSource(
  { db, fieldCryptoKeyRing }: Pick<ApiRuntime, "db" | "fieldCryptoKeyRing">,
  allowedHosts?: readonly string[],
  ollamaBaseUrl?: string,
  storagePublicEndpoint?: string,
): AgentModelSource {
  const { remote, hostsFor } = modelAccess(fieldCryptoKeyRing, allowedHosts, ollamaBaseUrl);
  async function load(slots: Slot[]) {
    // Resolve a complete run from one database snapshot. A switch or key rotation
    // affects the next run without changing the destination mid-conversation.
    const rows = await db
      .select({
        assignment: assignments,
        name: models.name,
        type: models.type,
        supportsVision: models.supportsVision,
        connection: connections,
      })
      .from(assignments)
      .innerJoin(models, eq(assignments.modelId, models.id))
      .innerJoin(connections, eq(models.connectionId, connections.id))
      .where(and(inArray(assignments.slot, slots), eq(models.enabled, true)));
    const bySlot = new Map(rows.map((row) => [row.assignment.slot, row]));
    function selected(slot: Exclude<Slot, "attachmentTranscription">) {
      const row = bySlot.get(slot);
      if (!row) throw new Error("Agent models have not been configured");
      const { name, assignment, connection } = row;
      const { api, reasoningEffort } = assignment;
      // A catalog revision can invalidate an earlier assignment between deployments.
      if (!supportsAssignmentEffort(connection.provider, name, assignment)) {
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
    const chat = bySlot.get("chat");
    let native: OpenAiModel | undefined;
    if (
      chat?.type === "llm" &&
      chat.assignment.api &&
      supportsAssignmentEffort(chat.connection.provider, chat.name, chat.assignment)
    ) {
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
      evaluation: bySlot.get("evaluation"),
    };
  }
  return {
    async loadAttachmentInputs() {
      return (await load(["chat", "attachmentTranscription"])).attachmentInputs;
    },
    async loadRunModels(agentId, meter, modelOverride) {
      const { selected, hasSlot, attachmentInputs, native, evaluation } = await load([
        "evaluation",
        "chat",
        "memory",
        "memoryEmbedding",
        "attachmentTranscription",
      ]);
      const defaultChat = await db
        .select({
          assignment: assignments,
          name: models.name,
          type: models.type,
          supportsVision: models.supportsVision,
          connection: connections,
        })
        .from(assignments)
        .innerJoin(models, eq(assignments.modelId, models.id))
        .innerJoin(connections, eq(models.connectionId, connections.id))
        .where(and(eq(assignments.slot, "chat"), eq(models.enabled, true)));
      const defaultChatRow = defaultChat[0];
      if (!defaultChatRow) throw new Error("Agent models have not been configured");

      let chat: LanguageOptions;
      let effectiveNative = native;
      let effectiveAttachments = attachmentInputs;
      let resolvedModel: ResolvedAgentModel = {
        modelId: defaultChatRow.assignment.modelId,
        modelName: defaultChatRow.name,
        reasoningEffort: defaultChatRow.assignment.reasoningEffort,
      };

      if (modelOverride) {
        const targetModelId = modelOverride.modelId ?? defaultChatRow.assignment.modelId;
        const isDefaultModel = targetModelId === defaultChatRow.assignment.modelId;
        let targetRow: {
          modelId: string;
          name: string;
          type: (typeof models.$inferSelect)["type"];
          supportsVision: boolean;
          connection: typeof connections.$inferSelect;
        };
        if (isDefaultModel) {
          targetRow = {
            modelId: defaultChatRow.assignment.modelId,
            name: defaultChatRow.name,
            type: defaultChatRow.type,
            supportsVision: defaultChatRow.supportsVision,
            connection: defaultChatRow.connection,
          };
        } else {
          const [candidate] = await db
            .select({
              modelId: models.id,
              name: models.name,
              type: models.type,
              enabled: models.enabled,
              supportsVision: models.supportsVision,
              connection: connections,
            })
            .from(models)
            .innerJoin(connections, eq(models.connectionId, connections.id))
            .where(eq(models.id, targetModelId));
          if (!candidate?.enabled) {
            throw new ChatRejected(400, { reasonCode: "MODEL_OVERRIDE_INVALID" });
          }
          targetRow = candidate;
        }
        if (
          targetRow.type !== "llm" ||
          !supportsScene(targetRow.connection.provider, "llm", targetRow.name)
        ) {
          throw new ChatRejected(400, { reasonCode: "MODEL_OVERRIDE_INVALID" });
        }
        const effectiveApi = isDefaultModel
          ? defaultChatRow.assignment.api!
          : resolveOverrideChatApi(
              targetRow.connection.provider,
              targetRow.name,
              defaultChatRow.assignment.api!,
            );
        const effectiveEffort =
          modelOverride.reasoningEffort !== undefined
            ? modelOverride.reasoningEffort
            : isDefaultModel
              ? defaultChatRow.assignment.reasoningEffort
              : null;
        if (
          !supportsAssignmentEffort(targetRow.connection.provider, targetRow.name, {
            slot: "chat",
            api: effectiveApi,
            reasoningEffort: effectiveEffort,
          })
        ) {
          throw new ChatRejected(400, { reasonCode: "REASONING_EFFORT_UNSUPPORTED" });
        }
        const target = remote(targetRow.connection);
        const selectedTarget = modelTarget({
          assignment: { modelId: targetRow.modelId },
          name: targetRow.name,
          connection: targetRow.connection,
        });
        chat = {
          model: targetRow.name,
          ...clientOptions(target, hostsFor(target), async () => {
            const [active] = await activeModelTarget(db, selectedTarget, targetRow.type);
            if (!active) throw new Error("The assigned model is no longer available");
          }),
          api: effectiveApi,
          reasoningEffort: effectiveEffort,
        };
        const media = modelMedia(
          targetRow.connection.provider,
          targetRow.name,
          effectiveApi,
          targetRow.supportsVision,
        );
        effectiveAttachments = attachmentInputs.transcription
          ? { transcription: attachmentInputs.transcription }
          : {};
        effectiveNative = undefined;
        if (media.image) {
          const mediaTarget = remote(targetRow.connection, false);
          connectionBase(mediaTarget, hostsFor(mediaTarget));
          effectiveAttachments.image = storagePublicEndpoint ? "url" : "data";
          if (media.native && targetRow.connection.apiKeyEncrypted) {
            effectiveNative = media.native;
            effectiveAttachments.pdf = { transport: "file", ...selectedTarget };
          }
        }
        resolvedModel = {
          modelId: targetRow.modelId,
          modelName: targetRow.name,
          reasoningEffort: effectiveEffort,
          overridden: true,
        };
      } else {
        chat = selected("chat");
      }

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
        adapter: effectiveNative ? nativeResponses(effectiveNative, chat) : agentAdapter(chat),
        // Pin the sampling decision to this run without requiring a working judge for chat.
        evaluationSampleRate: (evaluation?.assignment.samplePercent ?? 0) / 100,
        attachmentInputs: effectiveAttachments,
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
