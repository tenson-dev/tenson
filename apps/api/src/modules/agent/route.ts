import { createRoute, z } from "@hono/zod-openapi";
import {
  createAgentMemory,
  createChatPersistence,
  findFeedbackTarget,
  threadOwner,
  redactChatText,
  threadLocks,
  ThreadBusyError,
} from "@tenson/agent/server";
import { schema } from "@tenson/db";
import { agentFeedbackSchema, PERMISSIONS } from "@tenson/shared";
import { and, desc, eq } from "drizzle-orm";
import type { Context } from "hono";

import { DomainError } from "../../lib/errors";
import { logger } from "../../lib/observability";
import {
  type AppBindings,
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/openapi";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import { releaseMessageFiles } from "./attachments/references";
import { loadAgentCapabilities } from "./models/scenes";
import { agentCapabilities } from "./models/schema";
import { handleVoiceDictation } from "./transcribe";

export function reportAgentStoreError(err: unknown) {
  logger.warn({ scope: "agent:store", err }, "Agent cleanup or log polling failed");
}

export const agentId = "copilot";
export const chatPolicy = { permission: PERMISSIONS.AGENT_CHAT, blockImpersonation: true };
const tags = ["Agents"];
const params = z.object({ agentId: z.literal(agentId) });
export const threadParams = params.extend({ threadId: z.string().min(1).max(128) });
const title = z.string().trim().min(1).max(128);
const thread = z
  .object({ id: z.string(), title: z.string(), updatedAt: z.iso.datetime() })
  .openapi("AgentThread");
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const list = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads",
  tags,
  summary: "List my recent conversations",
  request: { params },
  responses: { 200: jsonResponse("Conversations", z.array(thread)), ...errors },
});
const rename = createRoute({
  method: "patch",
  path: "/api/agents/{agentId}/threads/{threadId}",
  tags,
  summary: "Rename my conversation",
  request: { params: threadParams, body: requiredJsonBody(z.strictObject({ title })) },
  responses: { 200: jsonResponse("Conversation", thread), ...errors },
});
const remove = createRoute({
  method: "delete",
  path: "/api/agents/{agentId}/threads/{threadId}",
  tags,
  summary: "Delete my conversation",
  request: { params: threadParams },
  responses: { 200: jsonResponse("Deleted", z.object({ deleted: z.literal(true) })), ...errors },
});
const memories = createRoute({
  method: "get",
  path: "/api/agents/memories",
  tags,
  summary: "List my memories",
  responses: {
    200: jsonResponse(
      "Memories",
      z.array(z.object({ id: z.uuid(), text: z.string() }).openapi("AgentMemory")),
    ),
    ...errors,
  },
});
const forget = createRoute({
  method: "delete",
  path: "/api/agents/memories",
  tags,
  summary: "Delete my memory",
  request: { query: z.object({ id: z.uuid() }) },
  responses: { 200: jsonResponse("Deleted", z.object({ deleted: z.literal(true) })), ...errors },
});
const feedback = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/feedback",
  tags,
  summary: "Rate an assistant reply in my conversation",
  request: { params, body: requiredJsonBody(agentFeedbackSchema.clone().openapi("AgentFeedback")) },
  responses: {
    202: jsonResponse("Feedback accepted", z.object({ accepted: z.literal(true) })),
    ...errors,
  },
});
const capabilities = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/capabilities",
  operationId: "getAgentCapabilities",
  tags,
  summary: "Get conversation readiness, available chat models and optional capability flags",
  request: { params },
  responses: { 200: jsonResponse("Agent capabilities", agentCapabilities), ...errors },
});
const transcribe = createRoute({
  method: "post",
  path: "/api/agents/transcribe",
  operationId: "transcribeAgentAudio",
  tags,
  summary: "Transcribe a short voice dictation audio clip into text",
  request: {
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.object({
            audio: z.instanceof(File).openapi({ type: "string", format: "binary" }),
            durationSeconds: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: jsonResponse(
      "Transcribed text",
      z.object({ text: z.string() }).openapi("AgentTranscriptionResult"),
    ),
    ...errorResponses(400, 401, 402, 403, 413, 429, 503),
  },
});
export const agentRouteContracts = [
  capabilities,
  transcribe,
  list,
  rename,
  remove,
  memories,
  forget,
  feedback,
];

export function agentMemory(runtime: ApiRuntime) {
  return createAgentMemory({
    client: runtime.redis,
    prefix: REDIS_KEY_PREFIXES.agentMemory,
    onError: reportAgentStoreError,
  });
}

function owner(c: Context<AppBindings>) {
  const { userId, deptId } = requireAuthzContext(c);
  return { agentId, userId, deptId, apiKeyId: c.get("apiKeyId") };
}
const threads = schema.agentThreads;
const fields = { id: threads.id, title: threads.title, updatedAt: threads.updatedAt };
function dto(row: Pick<typeof threads.$inferSelect, keyof typeof fields>) {
  return { ...row, updatedAt: row.updatedAt.toISOString() };
}
export function createAgentRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const { db, redis } = runtime;
  const prefix = REDIS_KEY_PREFIXES.agent;
  const memory = agentMemory(runtime);
  router.openapi({ ...capabilities, middleware: runtime.protect(chatPolicy) }, async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadAgentCapabilities(db), 200);
  });
  router.openapi(
    { ...transcribe, middleware: runtime.protect({ ...chatPolicy, rateTier: "sensitive" }) },
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return c.json(await handleVoiceDictation(c, runtime, agentId), 200);
    },
  );
  router.openapi({ ...feedback, middleware: runtime.protect(chatPolicy) }, async (c) => {
    const { threadId, messageId, runId, rating, tags, comment } = c.req.valid("json");
    const target = await findFeedbackTarget(db, owner(c), { threadId, messageId, runId });
    if (!target) throw DomainError.notFound("errors.notFound");
    await runtime.evaluations?.enqueue({
      kind: "score",
      score: {
        agentId,
        threadId,
        runId: target.runId,
        traceId: target.traceId ?? undefined,
        spanId: target.spanId ?? undefined,
        name: "feedback",
        subjectId: messageId ?? target.runId,
        value: rating === "up" ? 1 : 0,
        tags,
        comment: comment && redactChatText(comment),
      },
    });
    return c.json({ accepted: true as const }, 202);
  });
  router.openapi({ ...memories, middleware: runtime.protect(chatPolicy) }, async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json(await memory.list(owner(c)), 200);
  });
  router.openapi(
    { ...forget, middleware: runtime.protect({ ...chatPolicy, audit: "me:agent:forget" }) },
    async (c) => {
      if (!(await memory.delete(owner(c), c.req.valid("query").id)))
        throw DomainError.notFound("errors.notFound");
      return c.json({ deleted: true as const }, 200);
    },
  );
  router.openapi({ ...list, middleware: runtime.protect(chatPolicy) }, async (c) => {
    const rows = await db
      .select(fields)
      .from(threads)
      .where(threadOwner(owner(c)))
      .orderBy(desc(threads.updatedAt))
      .limit(100);
    return c.json(rows.map(dto), 200);
  });
  router.openapi(
    { ...rename, middleware: runtime.protect({ ...chatPolicy, audit: "me:agent:rename" }) },
    async (c) => {
      const [row] = await db
        .update(threads)
        .set({ title: c.req.valid("json").title, updatedAt: new Date() })
        .where(and(threadOwner(owner(c)), eq(threads.id, c.req.valid("param").threadId)))
        .returning(fields);
      if (!row) throw DomainError.notFound("errors.notFound");
      return c.json(dto(row), 200);
    },
  );
  router.openapi(
    { ...remove, middleware: runtime.protect({ ...chatPolicy, audit: "me:agent:delete" }) },
    async (c) => {
      const id = c.req.valid("param").threadId;
      const store = createChatPersistence({
        db,
        redis,
        prefix,
        owner: owner(c),
        storage: runtime.objectStorage,
        attachments: { release: releaseMessageFiles },
        onError: reportAgentStoreError,
      });
      try {
        const locks = threadLocks(redis, prefix, c.req.raw.signal, reportAgentStoreError);
        const deleted = await locks.withLock(id, () => store.deleteThread(id));
        if (!deleted) throw DomainError.notFound("errors.notFound");
      } catch (error) {
        if (error instanceof ThreadBusyError) throw DomainError.conflict("errors.conflict");
        throw error;
      }
      return c.json({ deleted: true as const }, 200);
    },
  );
  return router;
}
