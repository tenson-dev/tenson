import {
  ChatRejected,
  createMemoryModels,
  createOpenaiChat,
  OPENAI_CHAT_MODELS,
  type AgentModelOverride,
  type AttachmentInputs,
  createLanguageAdapter,
  createFallbackAdapter,
  type RunAdapter,
  type ModelCandidate,
  type OnModelFallback,
  type LanguageOptions,
  type AgentMeter,
  type AnyTextAdapter,
  type MemoryModels,
  type ResolvedAgentModel,
} from "@tenson/agent/server";
import { schema } from "@tenson/db";
import { allowSessionModelOverrideSetting } from "@tenson/shared/settings";
import { and, eq, inArray, or, sql } from "drizzle-orm";

import { logger } from "../../../lib/infra/observability";
import { createSafeNetworkFetch } from "../../../lib/infra/ssrf";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { resolveStrictSetting, type SettingsReader } from "../../settings/reader";
import { connectionBase, modelAccess, modelHeaders, type RemoteConnection } from "./connection";
import { modelContextWindow } from "./providers/catalog";
import { automaticCandidate, sessionModelApi, supportsAssignmentEffort } from "./reasoning";
import { supportsScene, validateMemorySlots } from "./scenes";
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
type ChatConfig = AgentModelScenes["chat"];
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
    onFallback?: OnModelFallback,
    maxExtractPerTurn?: number,
  ): Promise<AgentAdapters>;
  loadRegressionModels(
    config: NonNullable<ChatConfig>,
    useJudge: boolean,
    pinnedTarget?: ReturnType<typeof modelTarget>,
  ): Promise<{
    adapter: AnyTextAdapter;
    evaluator?: AnyTextAdapter;
  }>;
  loadEvaluationModel(): Promise<RunAdapter>;
}

export function clientOptions(
  target: RemoteConnection,
  allowedHosts: readonly string[],
  verifyTarget: () => Promise<void>,
  api?: LanguageOptions["api"] | null,
) {
  const base = connectionBase(target, allowedHosts);
  // The saved Gemini endpoint includes the OpenAI shim. Strip it only after
  // validating the fixed provider endpoint and only for native calls.
  const baseURL = api === "gemini" ? base.replace(/\/openai$/, "") : base;
  const send = createSafeNetworkFetch({ allowedHosts });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(baseURL + "/")) throw new Error("Invalid model destination");
    await verifyTarget();
    request.headers.delete("authorization");
    request.headers.delete("x-api-key");
    request.headers.delete("x-goog-api-key");
    if (api === "gemini") {
      if (target.apiKey) request.headers.set("x-goog-api-key", target.apiKey);
    } else modelHeaders(target).forEach((value, key) => request.headers.set(key, value));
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

export { createLanguageAdapter as agentAdapter };

type OpenAiModel = (typeof OPENAI_CHAT_MODELS)[number];

function modelMedia(
  provider: string,
  name: string,
  api: NonNullable<ChatConfig>["api"],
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
  const access = modelAccess(fieldCryptoKeyRing, allowedHosts, ollamaBaseUrl);
  const { remote, hostsFor } = access;
  async function load(slots: Slot[], override?: AgentModelOverride, config?: ChatConfig) {
    // Resolve a complete run from one database snapshot. A switch or key rotation
    // affects the next run without changing the destination mid-conversation.
    const rows = await db
      .select({
        assignment: assignments,
        modelId: models.id,
        name: models.name,
        type: models.type,
        api: models.api,
        supportsVision: models.supportsVision,
        contextWindow: models.contextWindow,
        reasoningEfforts: models.reasoningEfforts,
        inputPricePerMillion: models.inputPricePerMillion,
        outputPricePerMillion: models.outputPricePerMillion,
        connection: connections,
      })
      .from(models)
      .innerJoin(connections, eq(models.connectionId, connections.id))
      // An override may have no assignment. Read it alongside the slots so both
      // preflight and execution derive their media plan from one selection.
      .leftJoin(
        assignments,
        or(
          eq(assignments.modelId, models.id),
          sql`${models.id} = ANY(${assignments.fallbackModelIds})`,
        ),
      )
      .where(
        and(
          eq(models.enabled, true),
          or(
            inArray(assignments.slot, slots),
            config ? eq(models.id, config.modelId) : undefined,
            config?.fallbackModelIds?.length
              ? inArray(models.id, config.fallbackModelIds)
              : undefined,
            override?.modelId ? eq(models.id, override.modelId) : undefined,
          ),
        ),
      );
    const bySlot = new Map(
      rows.flatMap(({ assignment, ...row }) =>
        assignment?.modelId === row.modelId
          ? [
              [
                assignment.slot,
                {
                  ...row,
                  assignment:
                    assignment.api !== null
                      ? { ...assignment, api: assignment.api ?? row.api }
                      : assignment,
                },
              ] as const,
            ]
          : [],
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
        assignment: {
          ...config,
          api: config.api ?? target.api,
          fallbackModelIds: config.fallbackModelIds ?? [],
          attemptTimeoutMs: config.attemptTimeoutMs ?? null,
          slot: "chat",
          samplePercent: null,
        },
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
        api: sessionModelApi(
          target.connection.provider,
          target.name,
          target.modelId,
          {
            modelId: base.modelId,
            api: base.api,
          },
          target.reasoningEfforts,
          target.api,
        ),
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
      chat &&
      supportsAssignmentEffort(
        chat.connection.provider,
        chat.name,
        chat.assignment,
        chat.reasoningEfforts,
      );
    if (override && !chatSupportsEffort) {
      throw new ChatRejected(400, { reasonCode: "REASONING_EFFORT_UNSUPPORTED" });
    }
    function selected(slot: Exclude<Slot, "attachmentTranscription">, row = bySlot.get(slot)) {
      if (!row) throw new Error("Agent models have not been configured");
      const { name, assignment, connection } = row;
      const { api, reasoningEffort } = assignment;
      // A catalog revision can invalidate an earlier assignment between deployments.
      const supported =
        slot === "chat" && row === chat
          ? chatSupportsEffort
          : supportsAssignmentEffort(connection.provider, name, assignment, row.reasoningEfforts);
      if (!supported) {
        throw new Error("The assigned model no longer supports its reasoning effort");
      }
      const target = remote(connection);
      const selectedTarget = modelTarget(row);
      return {
        model: name,
        pricing: {
          modelId: row.modelId,
          inputPricePerMillion: row.inputPricePerMillion,
          outputPricePerMillion: row.outputPricePerMillion,
        },
        ...clientOptions(
          target,
          hostsFor(target),
          async () => {
            const [active] = await activeModelTarget(db, selectedTarget, row.type);
            if (!active) throw new Error("The assigned model is no longer available");
          },
          api,
        ),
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
    function language(slot: "chat" | "memory" | "evaluation", onFallback?: OnModelFallback) {
      const primary = bySlot.get(slot);
      if (!primary) throw new Error("Agent models have not been configured");
      function candidate(row: NonNullable<typeof chat>, nativeModel?: OpenAiModel): ModelCandidate {
        const options = selected(slot, row);
        return {
          modelId: row.modelId,
          modelName: row.name,
          connectionId: row.connection.id,
          api: options.api,
          reasoningEffort: options.reasoningEffort,
          supportsVision: row.supportsVision,
          contextWindow: row.contextWindow ?? modelContextWindow(row.connection.provider, row.name),
          pricing: options.pricing,
          fetch: options.fetch,
          create: (fetch) =>
            nativeModel
              ? nativeResponses(nativeModel, { ...options, fetch })
              : createLanguageAdapter({ ...options, fetch }),
        };
      }
      const first = candidate(primary, slot === "chat" ? native : undefined);
      const backups: ModelCandidate[] = [];
      for (const id of primary.assignment.fallbackModelIds) {
        if (id === primary.modelId) continue;
        const row = rows.find((item) => item.modelId === id);
        if (!row || row.type !== "llm") continue;
        const selection = automaticCandidate(
          row.connection.provider,
          row.name,
          slot,
          row.api ?? first.api,
          row.reasoningEfforts,
        );
        backups.push(
          candidate({
            ...row,
            assignment: { ...primary.assignment, modelId: id, ...selection },
          }),
        );
      }
      return createFallbackAdapter(first, backups, primary.assignment.attemptTimeoutMs, onFallback);
    }
    return {
      language,
      selected,
      catalog: rows,
      memory: bySlot.get("memory"),
      embedding: bySlot.get("memoryEmbedding"),
      attachmentInputs,
      chat,
      evaluation: bySlot.get("evaluation"),
    };
  }
  return {
    async loadAttachmentInputs(override, config) {
      return (await load(["chat", "attachmentTranscription"], override, config)).attachmentInputs;
    },
    async loadRunModels(agentId, meter, modelOverride, config, onFallback, maxExtractPerTurn) {
      const {
        selected,
        memory,
        embedding,
        catalog,
        attachmentInputs,
        language,
        chat: chatRow,
        evaluation,
      } = await load(
        ["evaluation", "chat", "memory", "memoryEmbedding", "attachmentTranscription"],
        modelOverride,
        config,
      );
      if (!chatRow) throw new Error("Agent models have not been configured");

      const resolvedModel: ResolvedAgentModel = {
        modelId: chatRow.modelId,
        modelName: chatRow.name,
        reasoningEffort: chatRow.assignment.reasoningEffort,
        connectionId: chatRow.connection.id,
        api: chatRow.assignment.api!,
        ...(modelOverride && { overridden: true }),
      };

      let memoryModels: MemoryModels | undefined;
      if (memory || embedding) {
        try {
          if (!memory || !embedding || !validateMemorySlots(access, memory, embedding, catalog))
            throw new Error("Invalid memory assignments");
          const { model, baseURL, apiKey, fetch, pricing } = selected("memoryEmbedding");
          const target = modelTarget(embedding);
          memoryModels = createMemoryModels(
            language("memory"),
            {
              model,
              baseURL,
              apiKey,
              fetch,
              pricing,
              gatewayId: embedding.connection.gatewayId,
              async isCurrent(tx) {
                // Hold the assignment and its registered target until the memory write commits.
                const [active] = await activeModelTarget(tx, target, "embedding").for("share");
                if (!active) return false;
                const [assignment] = await tx
                  .select({ slot: assignments.slot })
                  .from(assignments)
                  .where(
                    and(
                      eq(assignments.slot, "memoryEmbedding"),
                      eq(assignments.modelId, target.modelId),
                    ),
                  )
                  .for("share");
                return !!assignment;
              },
            },
            agentId,
            meter,
            maxExtractPerTurn,
          );
        } catch {
          logger.warn(
            { scope: "agent:memory", phase: "recall", code: "model_changed" },
            "Agent Memory assignments are unavailable",
          );
        }
      }
      return {
        adapter: language("chat", onFallback),
        // Pin the sampling decision to this run without requiring a working judge for chat.
        evaluationSampleRate: (evaluation?.assignment.samplePercent ?? 0) / 100,
        attachmentInputs,
        memoryModels,
        resolvedModel,
      };
    },
    async loadRegressionModels(config, useJudge, pinnedTarget) {
      // Pin the batch to one model and verify its frozen identity before executing.
      const { language, evaluation, chat } = await load(useJudge ? ["evaluation"] : [], undefined, {
        ...config,
        fallbackModelIds: [],
        attemptTimeoutMs: config.attemptTimeoutMs ?? 60000,
      });
      if (
        pinnedTarget &&
        (!chat ||
          chat.modelId !== pinnedTarget.modelId ||
          chat.name !== pinnedTarget.name ||
          chat.connection.id !== pinnedTarget.connectionId ||
          chat.connection.accessVersion !== pinnedTarget.connectionVersion)
      ) {
        throw new Error("The frozen evaluation model target has drifted");
      }
      return {
        adapter: language("chat"),
        evaluator: evaluation ? language("evaluation") : undefined,
      };
    },
    async loadEvaluationModel() {
      const { language } = await load(["evaluation"]);
      return language("evaluation");
    },
  };
}
