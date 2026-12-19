import {
  createMemoryModels,
  createOpenaiChat,
  OPENAI_CHAT_MODELS,
  type AttachmentInputs,
  openaiCompatibleText,
  type AgentMeter,
  type AnyTextAdapter,
  type MemoryModels,
} from "@workspace/agent/server";
import { schema } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";

import type { ApiRuntime } from "../../../lib/runtime";
import { createSafeNetworkFetch, isHostAllowlisted } from "../../../lib/ssrf";
import { connectionBase, modelAccess, modelHeaders, type RemoteConnection } from "./connection";
import { providers } from "./providers";
import { supportsAssignmentEffort } from "./reasoning";
import type { AgentModelScenes } from "./schema";
import { transcriptionProtocol } from "./transcription";

const {
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
type Slot = (typeof assignments.$inferSelect)["slot"];
export type AgentAdapters = {
  adapter: AnyTextAdapter;
  attachmentInputs?: AttachmentInputs;
  memoryModels: MemoryModels;
  attachmentTranscription?: AttachmentInputs["transcription"];
};
export interface AgentModelSource {
  loadAttachmentInputs: () => Promise<AttachmentInputs>;
  loadRunModels(agentId: string, meter?: AgentMeter): Promise<AgentAdapters>;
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
): {
  image?: boolean;
  native?: OpenAiModel;
} {
  if (provider === "openai") {
    // The compatible adapter does not declare modalities. Require exact
    // SDK metadata and a Responses adapter that can consume Files IDs.
    const model = OPENAI_CHAT_MODELS.find((id) => id === name);
    if (!model) return {};
    const adapter = createOpenaiChat(model, "managed");
    const inputs: readonly string[] | undefined = adapter.inputModalities;
    if (!inputs?.includes("image")) return {};
    const native =
      api === "responses" && inputs.includes("document") && adapter.supportsFileSources;
    return { image: true, native: native ? model : undefined };
  }
  if (api !== "chat-completions") return {};
  const preset = providers
    .find((item) => item.id === provider)
    ?.models.find((item) => item.name === name);
  return { image: preset?.types.includes("chat") && preset.types.includes("vision") };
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
  imageUrlHosts: readonly string[] = [],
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
      return {
        model: name,
        ...clientOptions(target, hostsFor(target), async () => {
          // Reassignment affects future runs. A changed or retired destination
          // must never receive this run's remaining requests or credential.
          const [active] = await db
            .select({ id: models.id })
            .from(models)
            .innerJoin(connections, eq(models.connectionId, connections.id))
            .where(
              and(
                eq(models.id, assignment.modelId),
                eq(models.enabled, true),
                eq(models.name, name),
                eq(models.type, row.type),
                eq(connections.id, connection.id),
                eq(connections.accessVersion, connection.accessVersion),
              ),
            );
          if (!active) throw new Error("The assigned model is no longer available");
        }),
        api: api!,
        reasoningEffort,
      };
    }
    // Only the Worker needs the transcription credential. A missing assignment
    // must never make conversation or memory depend on a speech service.
    const speech = bySlot.get("attachmentTranscription");
    const attachmentTranscription =
      speech?.type === "asr" && transcriptionProtocol(speech.connection.provider, speech.name)
        ? {
            modelId: speech.assignment.modelId,
            name: speech.name,
            connectionId: speech.connection.id,
            connectionVersion: speech.connection.accessVersion,
          }
        : undefined;
    const chat = bySlot.get("chat");
    const attachmentInputs: AttachmentInputs = {};
    let native: OpenAiModel | undefined;
    if (attachmentTranscription) attachmentInputs.transcription = attachmentTranscription;
    if (
      chat?.type === "chat" &&
      chat.assignment.api &&
      supportsAssignmentEffort(chat.connection.provider, chat.name, chat.assignment)
    ) {
      const media = modelMedia(chat.connection.provider, chat.name, chat.assignment.api);
      if (media.image) {
        // The deployment declares which model hosts may fetch from the signed
        // storage endpoint. This list never authorizes an outbound API request.
        const target = remote(chat.connection, false);
        const endpoint = connectionBase(target, hostsFor(target));
        attachmentInputs.image = isHostAllowlisted(new URL(endpoint), imageUrlHosts)
          ? "url"
          : "data";
        if (media.native && chat.connection.apiKeyEncrypted) {
          native = media.native;
          attachmentInputs.pdf = {
            transport: "file",
            modelId: chat.assignment.modelId,
            name: chat.name,
            connectionId: chat.connection.id,
            connectionVersion: chat.connection.accessVersion,
          };
        }
      }
    }
    return { selected, attachmentTranscription, attachmentInputs, native };
  }
  return {
    async loadAttachmentInputs() {
      return (await load(["chat", "attachmentTranscription"])).attachmentInputs;
    },
    async loadRunModels(agentId, meter) {
      const { selected, attachmentTranscription, attachmentInputs, native } = await load([
        "chat",
        "memory",
        "memoryEmbedding",
        "attachmentTranscription",
      ]);
      const { model, baseURL, apiKey, fetch } = selected("memoryEmbedding");
      const chat = selected("chat");
      return {
        adapter: native ? nativeResponses(native, chat) : agentAdapter(chat),
        attachmentInputs,
        attachmentTranscription,
        memoryModels: createMemoryModels(
          agentAdapter(selected("memory")),
          { model, baseURL, apiKey, fetch },
          agentId,
          meter,
        ),
      };
    },
    async loadEvaluationModel() {
      const { selected } = await load(["evaluation"]);
      return agentAdapter(selected("evaluation"));
    },
  };
}
