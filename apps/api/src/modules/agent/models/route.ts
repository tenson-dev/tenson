import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { streamSSE } from "hono/streaming";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { debugBody, debugResult, streamDebugBody, streamDebugEvent } from "./debug/schema";
import { streamDebug } from "./debug/stream";
import { createOllamaService, ollamaStatus, pullBody } from "./providers/ollama";
import {
  batchBody,
  discoveryBody,
  discoveryResult,
  modelBody,
  modelConnection,
  modelConnectionBody,
  modelIdParams,
  modelItem,
  modelList,
} from "./schema";
import { createAgentModelService } from "./service";

const tags = ["Agents"];
const list = createRoute({
  method: "get",
  path: "/api/agents/models",
  operationId: "listAgentModels",
  tags,
  summary: "List models",
  description: "List models, shared connections and supported providers",
  responses: {
    200: jsonResponse("Model catalog", modelList),
    ...errorResponses(401, 403, 429),
  },
});
const status = createRoute({
  method: "get",
  path: "/api/agents/models/ollama",
  operationId: "getOllamaStatus",
  tags,
  summary: "Get Ollama status",
  description: "Check Ollama and list installed models",
  responses: {
    200: jsonResponse("Ollama status and installed models", ollamaStatus),
    ...errorResponses(401, 403, 429),
  },
});
const pull = createRoute({
  method: "post",
  path: "/api/agents/models/ollama/pull",
  operationId: "pullOllamaModel",
  tags,
  summary: "Pull Ollama model",
  description: "Download a model on the configured Ollama server",
  request: { body: requiredJsonBody(pullBody) },
  responses: {
    200: {
      description:
        "application/x-ndjson stream of Ollama progress events, ending in success or error",
    },
    ...errorResponses(400, 401, 403, 429),
  },
});
const create = createRoute({
  method: "post",
  path: "/api/agents/models",
  operationId: "createAgentModel",
  tags,
  summary: "Create model",
  description: "Create a model with a new or existing connection",
  request: { body: requiredJsonBody(modelBody) },
  responses: {
    201: jsonResponse("Created model", modelItem),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});
const discover = createRoute({
  method: "post",
  path: "/api/agents/models/discover",
  operationId: "discoverAgentModels",
  tags,
  summary: "Discover models",
  description: "List candidate models for a new or existing connection without saving it",
  request: { body: requiredJsonBody(discoveryBody) },
  responses: {
    200: jsonResponse("Model candidates", discoveryResult),
    ...errorResponses(400, 401, 403, 404, 429),
  },
});
const addBatch = createRoute({
  method: "post",
  path: "/api/agents/models/batch",
  operationId: "createAgentModelBatch",
  tags,
  summary: "Batch create models",
  description: "Add selected models on one connection in a single transaction",
  request: { body: requiredJsonBody(batchBody) },
  responses: {
    201: jsonResponse("Created models", z.object({ items: z.array(modelItem) })),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});
const update = createRoute({
  method: "put",
  path: "/api/agents/models/{id}",
  operationId: "updateAgentModel",
  tags,
  summary: "Update model",
  description: "Update a model or switch its connection",
  request: { params: modelIdParams, body: requiredJsonBody(modelBody) },
  responses: {
    200: jsonResponse("Updated model", modelItem),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});
const remove = createRoute({
  method: "delete",
  path: "/api/agents/models/{id}",
  operationId: "deleteAgentModel",
  tags,
  summary: "Delete model",
  description: "Delete a model and release its connection when no longer used",
  request: { params: modelIdParams },
  responses: {
    200: jsonResponse("Deleted model", z.object({ deleted: z.literal(true) })),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});
const debug = createRoute({
  method: "post",
  path: "/api/agents/models/{id}/debug",
  operationId: "debugAgentModel",
  tags,
  summary: "Debug model",
  description: "Run one test with a saved model",
  request: { params: modelIdParams, body: requiredJsonBody(debugBody) },
  responses: {
    200: jsonResponse("Model test result", debugResult),
    ...errorResponses(400, 401, 403, 404, 413, 429),
  },
});
const debugStream = createRoute({
  method: "post",
  path: "/api/agents/models/{id}/debug/stream",
  operationId: "streamAgentModelDebug",
  tags,
  summary: "Stream model debug",
  description: "Stream a multi-turn test of a saved language model",
  request: { params: modelIdParams, body: requiredJsonBody(streamDebugBody) },
  responses: {
    200: {
      description: "SSE events with JSON data. Text and reasoning deltas end with done or error.",
      content: { "text/event-stream": { schema: streamDebugEvent } },
    },
    ...errorResponses(400, 401, 403, 404, 413, 429),
  },
});
const test = createRoute({
  method: "post",
  path: "/api/agents/models/test",
  operationId: "testAgentModel",
  tags,
  summary: "Test model",
  description: "Test model connectivity without saving the draft",
  request: { body: requiredJsonBody(modelBody) },
  responses: {
    200: jsonResponse("Model responded", z.object({ ok: z.literal(true) })),
    ...errorResponses(400, 401, 403, 404, 429),
  },
});
const updateConnection = createRoute({
  method: "put",
  path: "/api/agents/models/connections/{id}",
  operationId: "updateAgentModelConnection",
  tags,
  summary: "Update model connection",
  description: "Edit a shared connection for every model using it",
  request: { params: modelIdParams, body: requiredJsonBody(modelConnectionBody) },
  responses: {
    200: jsonResponse("Updated shared connection", modelConnection),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});

export const agentModelRouteContracts = [
  status,
  pull,
  list,
  create,
  discover,
  addBatch,
  update,
  remove,
  test,
  debug,
  debugStream,
  updateConnection,
];

export function createAgentModelRoute(runtime: ApiRuntime) {
  const service = createAgentModelService(runtime);
  const ollama = createOllamaService(runtime.modelAccess.ollamaBaseUrl);
  const router = createOpenAPIApp();
  const protectWrite = (permission: PermissionCode) =>
    runtime.protect({
      permission,
      blockImpersonation: true,
      audit: { action: permission, omitRequestBody: true },
    });

  router.openapi(
    {
      ...status,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MODEL_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => c.json(await ollama.status(c.req.raw.signal), 200),
  );
  router.openapi({ ...pull, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_PULL) }, async (c) => {
    const body = await ollama.pull(c.req.valid("json").model, c.req.raw.signal);
    return new Response(body, {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  });
  router.openapi(
    {
      ...list,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MODEL_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => c.json(await service.list(), 200),
  );
  router.openapi(
    { ...create, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_CREATE) },
    async (c) => c.json(await service.save(c.req.valid("json")), 201),
  );
  router.openapi(
    { ...discover, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_CREATE) },
    async (c) => c.json(await service.discover(c.req.valid("json"), c.req.raw.signal), 200),
  );
  router.openapi(
    { ...addBatch, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_CREATE) },
    async (c) => c.json(await service.addBatch(c.req.valid("json")), 201),
  );
  router.openapi(
    { ...update, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_UPDATE) },
    async (c) => c.json(await service.save(c.req.valid("json"), c.req.valid("param").id), 200),
    // A non-UUID path segment does not identify a model. Keep body errors on the standard 400 path.
    (result, c) =>
      !result.success && result.target === "param" ? c.notFound() : router.defaultHook?.(result, c),
  );
  router.openapi(
    { ...remove, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_DELETE) },
    async (c) => {
      await service.remove(c.req.valid("param").id);
      return c.json({ deleted: true } as const, 200);
    },
  );
  router.openapi(
    { ...updateConnection, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_UPDATE) },
    async (c) =>
      c.json(await service.updateConnection(c.req.valid("param").id, c.req.valid("json")), 200),
  );
  router.openapi({ ...test, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_TEST) }, async (c) => {
    await service.test(c.req.valid("json"), c.req.raw.signal);
    return c.json({ ok: true } as const, 200);
  });
  router.openapi(
    { ...debug, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_TEST) },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await service.debug(c.req.valid("param").id, c.req.valid("json"), c.req.raw.signal),
        200,
      );
    },
  );
  router.openapi(
    { ...debugStream, middleware: protectWrite(PERMISSIONS.AGENT_MODEL_TEST) },
    async (c) => {
      const body = c.req.valid("json");
      const target = await service.prepareDebugStream(c.req.valid("param").id, body);
      c.header("X-Accel-Buffering", "no");
      const response = streamSSE(c, (stream) =>
        streamDebug(stream, c.req.raw.signal, target, body),
      );
      response.headers.set("Cache-Control", "no-store");
      return response;
    },
  );
  return router;
}
