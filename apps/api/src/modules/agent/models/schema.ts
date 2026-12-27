import { z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";
import { validationMessage } from "@tenson/shared";

const modelType = z.enum(schema.agentModelTypes);
const id = z.uuid();
const connectionFields = {
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.agentModelConnectionRequired"))
    .max(128),
  provider: z.string().trim().min(1).max(64),
  baseUrl: z.string().trim().min(1, validationMessage("validation.agentModelUrlInvalid")).max(2048),
  accountId: z.string().trim().max(128),
  gatewayId: z.string().trim().max(128),
};
const reasoningEffort = z.enum(schema.agentReasoningEfforts);
const modelApi = z.enum(schema.agentModelApis);
const price = z.int32().nonnegative().nullable().describe("Micro-USD per million tokens");
const overrides = {
  api: modelApi.nullable(),
  contextWindow: z.int32().positive().nullable(),
  inputPricePerMillion: price,
  outputPricePerMillion: price,
  reasoningEfforts: z
    .array(reasoningEffort)
    .refine((items) => new Set(items).size === items.length)
    .nullable(),
};
const optionalOverrides = z.object(overrides).partial().shape;
const modelFields = {
  ...optionalOverrides,
  name: z.string().trim().min(1, validationMessage("validation.agentModelNameRequired")).max(256),
  displayName: z.string().trim().max(128),
  type: modelType,
  supportsVision: z.boolean().default(false),
  enabled: z.boolean(),
};

export const modelIdParams = z.object({ id });
export const modelConnectionBody = z
  .strictObject({
    ...connectionFields,
    apiKey: z
      .string()
      .trim()
      .min(1, validationMessage("validation.agentModelApiKeyRequired"))
      .max(4096)
      .optional()
      .openapi({ writeOnly: true }),
  })
  .openapi("AgentModelConnectionBody");
export const modelBody = z
  .union([
    z.strictObject({ ...modelFields, connectionId: id }),
    z.strictObject({ ...modelFields, connection: modelConnectionBody }),
  ])
  .refine(
    (body) =>
      body.type === "llm" ||
      (!body.supportsVision &&
        body.api == null &&
        body.contextWindow == null &&
        body.outputPricePerMillion == null &&
        body.reasoningEfforts == null &&
        (body.type === "embedding" || body.inputPricePerMillion == null)),
  )
  .openapi("AgentModelBody");

const candidate = z
  .object({
    name: modelFields.name,
    displayName: modelFields.displayName,
    supportsVision: z.boolean(),
  })
  .strict()
  .openapi("AgentModelCandidate");
const batchCandidate = z
  .object({
    name: modelFields.name,
    displayName: modelFields.displayName,
    supportsVision: z.boolean().default(false),
  })
  .strict();

export const discoveryBody = z
  .union([
    z.strictObject({ type: modelType, connectionId: id }),
    z.strictObject({ type: modelType, connection: modelConnectionBody.omit({ name: true }) }),
  ])
  .openapi("AgentModelDiscoveryBody");
const directorySource = z.enum(["public", "account", "server"]);
export const discoveryResult = z
  .object({
    source: directorySource,
    items: z.array(candidate),
  })
  .openapi("AgentModelDiscovery");

const batchFields = {
  type: modelType,
  api: modelApi.nullable().optional(),
  enabled: modelFields.enabled,
  items: z
    .array(batchCandidate)
    .min(1)
    .refine((items) => new Set(items.map((item) => item.name)).size === items.length),
};
export const batchBody = z
  .union([
    z.strictObject({ ...batchFields, connectionId: id }),
    z.strictObject({ ...batchFields, connection: modelConnectionBody }),
  ])
  .refine(
    (body) =>
      body.type === "llm" || (body.api == null && body.items.every((item) => !item.supportsVision)),
  )
  .openapi("AgentModelBatchBody");
export type AgentModelDiscoveryBody = z.output<typeof discoveryBody>;
export type AgentModelDiscovery = z.output<typeof discoveryResult>;
export type AgentModelBatchBody = z.output<typeof batchBody>;

export const modelItem = z
  .object({
    ...overrides,
    id,
    name: modelFields.name,
    displayName: modelFields.displayName,
    type: modelType,
    supportsVision: z.boolean(),
    enabled: z.boolean(),
    connectionId: id,
  })
  .openapi("AgentModel");
export const modelConnection = z
  .object({ id, ...connectionFields, hasApiKey: z.boolean() })
  .openapi("AgentModelConnection");
const modelProvider = z
  .object({
    id: z.string(),
    baseUrl: z.string(),
    directorySource,
    types: z.array(modelType),
    models: z.array(
      z.object({
        name: z.string(),
        type: modelType,
        supportsVision: z.boolean(),
        contextWindow: z.int32().positive().optional(),
      }),
    ),
  })
  .openapi("AgentModelProvider");
export const attachmentModelQuery = z.object({
  modelId: id.optional(),
  reasoningEffort: reasoningEffort.optional(),
});
const modelEfforts = z.object({
  anthropic: z.array(reasoningEffort).optional(),
  gemini: z.array(reasoningEffort).optional(),
  responses: z.array(reasoningEffort).optional(),
  "chat-completions": z.array(reasoningEffort).optional(),
  chatCompletionsWithTools: z
    .array(reasoningEffort)
    .optional()
    .describe(
      "When present, tool calls require an explicit listed effort. An empty list rules out this protocol for conversation tools.",
    ),
  debug: z.array(reasoningEffort).optional(),
});
export type ModelEfforts = z.output<typeof modelEfforts>;

const sampleError = validationMessage("validation.agentEvaluationSamplePercent");
const languageModel = z.strictObject({
  modelId: id,
  fallbackModelIds: z.array(id).optional(),
  attemptTimeoutMs: z.int().positive().max(2147483647).nullable().optional(),
  api: z.enum(schema.agentModelApis),
  reasoningEffort: reasoningEffort.nullable(),
});
export const modelScenes = z
  .strictObject({
    chat: languageModel.nullable(),
    memory: languageModel.extend({ embeddingModelId: id }).nullable(),
    knowledge: z
      .strictObject({ embeddingModelId: id, rerankModelId: id.nullable() })
      .nullable()
      .default(null),
    evaluation: languageModel
      .extend({
        samplePercent: z.int(sampleError).min(0, sampleError).max(100, sampleError),
      })
      .nullable(),
    attachmentTranscriptionModelId: id.nullable(),
  })
  .openapi("AgentModelScenes");
export type AgentModelScenes = z.output<typeof modelScenes>;

const capabilityModelEfforts = z.object({
  levels: z.array(reasoningEffort),
  required: z.boolean(),
});
export const capabilityModel = z
  .object({
    id,
    name: modelFields.name,
    displayName: modelFields.displayName,
    supportsVision: z.boolean(),
    reasoningEfforts: capabilityModelEfforts.optional(),
  })
  .openapi("AgentCapabilityModel");
export const agentCapabilities = z
  .object({
    chatReady: z.boolean(),
    chatEnabled: z.boolean().optional(),
    allowSessionModelOverride: z.boolean(),
    attachmentMaxFiles: z.int().positive().optional(),
    dictationMaxSizeMb: z.int().positive().optional(),
    dictationMaxDurationSeconds: z.int().positive().optional(),
    defaultChat: z
      .object({
        modelId: id,
        api: z.enum(schema.agentModelApis),
        reasoningEffort: reasoningEffort.nullable(),
      })
      .nullable(),
    models: z.array(capabilityModel),
    memoryEnabled: z.boolean(),
    transcriptionEnabled: z.boolean(),
    mcpAuthNeeded: z.array(z.object({ slug: z.string(), name: z.string() })).optional(),
  })
  .openapi("AgentCapabilities");
export type AgentCapabilities = z.output<typeof agentCapabilities>;

const sceneModel = z
  .strictObject({
    id,
    name: modelFields.name,
    displayName: modelFields.displayName,
    type: modelType,
    api: modelApi.nullable(),
    connectionName: connectionFields.name,
    provider: connectionFields.provider,
  })
  .openapi("AgentSceneModel");

export const sceneSettings = z
  .strictObject({
    scenes: z.union([modelScenes, z.null()]),
    models: z.array(sceneModel),
    reasoningEfforts: z.record(id, modelEfforts),
  })
  .openapi("AgentSceneSettings");
export type AgentSceneSettings = z.output<typeof sceneSettings>;

export const modelList = z
  .object({
    items: z.array(modelItem),
    connections: z.array(modelConnection),
    providers: z.array(modelProvider),
    reasoningEfforts: z.record(id, modelEfforts),
  })
  .openapi("AgentModelList");

export type AgentModelBody = z.output<typeof modelBody>;
export type AgentModelConnectionBody = z.output<typeof modelConnectionBody>;
