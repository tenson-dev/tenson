import { createRoute, z } from "@hono/zod-openapi";
import {
  MemoryError,
  createAgentMemory,
  createChatPersistence,
  findFeedbackTarget,
  threadOwner,
  redactChatText,
  threadLocks,
  ThreadBusyError,
} from "@tenson/agent/server";
import { matchesKeyword, schema } from "@tenson/db";
import { agentFeedbackSchema, PERMISSIONS, validationMessage } from "@tenson/shared";
import { and, arrayContains, desc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { Context } from "hono";

import { DomainError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/i18n";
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
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import {
  currentAttachmentActor,
  releaseMessageFiles,
  visibleMessageFiles,
} from "./attachments/references";
import { agentSlug, resolveAgent } from "./definitions/access";
import { chatConfig } from "./definitions/service";
import { scopeWhere } from "./mcp/oauth";
import { loadAgentCapabilities } from "./models/scenes";
import { agentCapabilities } from "./models/schema";
import {
  buildThreadMarkdownDisposition,
  collectTranscriptAttachmentSelections,
  renderThreadMarkdown,
} from "./thread-export";
import { handleVoiceDictation } from "./transcribe";

export function reportAgentStoreError(err: unknown) {
  if (err instanceof MemoryError) {
    logger.warn(
      { scope: "agent:memory", phase: err.phase, code: err.code },
      "Agent Memory operation failed",
    );
    return;
  }
  logger.warn({ scope: "agent:store", err }, "Agent cleanup or log polling failed");
}

export const chatPolicy = { permission: PERMISSIONS.AGENT_CHAT, blockImpersonation: true };
const tags = ["Agents"];
const params = z.object({ agentId: agentSlug });
export const threadParams = params.extend({ threadId: z.string().min(1).max(128) });
const title = z.string().trim().min(1).max(128);
const archivedFilter = z.enum(["active", "archived", "all"]);
const listThreadsQuery = z.object({
  keyword: z.string().trim().max(128).optional(),
  archived: archivedFilter.optional(),
});
const updateThreadBody = z
  .strictObject({
    title: title.optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine(
    (data) => data.title !== undefined || data.pinned !== undefined || data.archived !== undefined,
    { error: validationMessage("validation.agentThreadUpdateEmpty") },
  );
const thread = z
  .object({
    id: z.string(),
    title: z.string(),
    updatedAt: z.iso.datetime(),
    pinnedAt: z.iso.datetime().nullable(),
    archivedAt: z.iso.datetime().nullable(),
  })
  .openapi("AgentThread");
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const list = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads",
  tags,
  summary: "List my recent conversations",
  request: { params, query: listThreadsQuery },
  responses: { 200: jsonResponse("Conversations", z.array(thread)), ...errors },
});
const getThread = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}",
  tags,
  request: { params: threadParams },
  responses: { 200: jsonResponse("Conversation", thread), ...errors },
});
const updateThread = createRoute({
  method: "patch",
  path: "/api/agents/{agentId}/threads/{threadId}",
  tags,
  summary: "Update my conversation",
  request: { params: threadParams, body: requiredJsonBody(updateThreadBody) },
  responses: { 200: jsonResponse("Conversation", thread), ...errors },
});
const exportThread = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/export",
  tags,
  summary: "Export my conversation as redacted Markdown",
  request: { params: threadParams },
  responses: {
    200: {
      description: "Redacted Markdown transcript",
      content: { "text/markdown": { schema: z.string() } },
    },
    ...errors,
  },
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
    query: z.object({ agentId: agentSlug.optional() }),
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
  getThread,
  updateThread,
  exportThread,
  remove,
  memories,
  forget,
  feedback,
];

export function agentMemory(runtime: Pick<ApiRuntime, "db" | "redis">) {
  return createAgentMemory({
    db: runtime.db,
    client: runtime.redis,
    prefix: REDIS_KEY_PREFIXES.agentMemory,
    onError: reportAgentStoreError,
  });
}

function owner(c: Context<AppBindings>, agentId: string) {
  const { userId, deptId } = requireAuthzContext(c);
  return { agentId, userId, deptId, apiKeyId: c.get("apiKeyId") };
}
const threads = schema.agentThreads;
const fields = {
  id: threads.id,
  title: threads.title,
  updatedAt: threads.updatedAt,
  pinnedAt: threads.pinnedAt,
  archivedAt: threads.archivedAt,
};
function dto(row: Pick<typeof threads.$inferSelect, keyof typeof fields>) {
  return {
    id: row.id,
    title: row.title,
    updatedAt: row.updatedAt.toISOString(),
    pinnedAt: row.pinnedAt ? row.pinnedAt.toISOString() : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  };
}
export function createAgentRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const { db, redis } = runtime;
  const prefix = REDIS_KEY_PREFIXES.agent;
  const memory = agentMemory(runtime);
  async function threadActor(c: Context<AppBindings>, slug: string) {
    const agent = await resolveAgent(db, requireAuthzContext(c), slug);
    return owner(c, agent.slug);
  }
  router.openapi({ ...capabilities, middleware: runtime.protect(chatPolicy) }, async (c) => {
    c.header("Cache-Control", "private, no-store");
    const actor = requireAuthzContext(c);
    const agent = await resolveAgent(db, actor, c.req.valid("param").agentId);
    const base = await loadAgentCapabilities(
      db,
      runtime.settings,
      runtime.modelAccess,
      chatConfig(agent),
    );
    const auth = requireAuthContext(c);
    if (auth.impersonatedBy || c.get("apiKeyId")) {
      return c.json({ ...base, mcpAuthNeeded: [] }, 200);
    }
    const mcpServers = schema.agentMcpServers;
    const userTokens = schema.agentMcpUserTokens;
    const oauthRows = await db
      .select({
        slug: mcpServers.slug,
        name: mcpServers.name,
        tokenId: userTokens.id,
        expiresAt: userTokens.expiresAt,
      })
      .from(mcpServers)
      .leftJoin(
        userTokens,
        and(eq(userTokens.serverId, mcpServers.id), eq(userTokens.userId, actor.userId)),
      )
      .where(
        and(
          eq(mcpServers.status, "active"),
          eq(mcpServers.authMode, "oauth2"),
          arrayContains(mcpServers.agentIds, [agent.slug]),
          scopeWhere(actor),
        ),
      );
    const now = Date.now();
    const mcpAuthNeeded = oauthRows
      .filter((row) => !row.tokenId || (row.expiresAt !== null && row.expiresAt.getTime() <= now))
      .map(({ slug, name }) => ({ slug, name }));
    return c.json({ ...base, mcpAuthNeeded }, 200);
  });
  router.openapi(
    { ...transcribe, middleware: runtime.protect({ ...chatPolicy, rateTier: "sensitive" }) },
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const agentId = c.req.valid("query").agentId ?? "copilot";
      await resolveAgent(db, requireAuthzContext(c), agentId);
      return c.json(await handleVoiceDictation(c, runtime, agentId), 200);
    },
  );
  router.openapi({ ...feedback, middleware: runtime.protect(chatPolicy) }, async (c) => {
    const { threadId, messageId, runId, rating, tags, comment } = c.req.valid("json");
    const target = await findFeedbackTarget(
      db,
      await threadActor(c, c.req.valid("param").agentId),
      { threadId, messageId, runId },
    );
    if (!target) throw DomainError.notFound("errors.notFound");
    await runtime.evaluations?.enqueue({
      kind: "score",
      score: {
        agentId: c.req.valid("param").agentId,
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
    return c.json(await memory.list(owner(c, "copilot")), 200);
  });
  router.openapi(
    { ...forget, middleware: runtime.protect({ ...chatPolicy, audit: "me:agent:forget" }) },
    async (c) => {
      if (!(await memory.delete(owner(c, "copilot"), c.req.valid("query").id)))
        throw DomainError.notFound("errors.notFound");
      return c.json({ deleted: true as const }, 200);
    },
  );
  router.openapi({ ...getThread, middleware: runtime.protect(chatPolicy) }, async (c) => {
    const { agentId, threadId } = c.req.valid("param");
    const [row] = await db
      .select(fields)
      .from(threads)
      .where(and(threadOwner(await threadActor(c, agentId)), eq(threads.id, threadId)));
    if (!row) throw DomainError.notFound("errors.notFound");
    return c.json(dto(row), 200);
  });
  router.openapi({ ...list, middleware: runtime.protect(chatPolicy) }, async (c) => {
    const { keyword, archived = "active" } = c.req.valid("query");
    const archiveCondition =
      archived === "active"
        ? isNull(threads.archivedAt)
        : archived === "archived"
          ? isNotNull(threads.archivedAt)
          : undefined;
    const rows = await db
      .select(fields)
      .from(threads)
      .where(
        and(
          threadOwner(await threadActor(c, c.req.valid("param").agentId)),
          eq(threads.runtimeMode, "chat"),
          archiveCondition,
          matchesKeyword(keyword, threads.title),
        ),
      )
      .orderBy(sql`${threads.pinnedAt} DESC NULLS LAST`, desc(threads.updatedAt))
      .limit(100);
    return c.json(rows.map(dto), 200);
  });
  router.openapi(
    { ...updateThread, middleware: runtime.protect({ ...chatPolicy, audit: "me:agent:update" }) },
    async (c) => {
      const body = c.req.valid("json");
      const updates: {
        title?: string;
        updatedAt?: Date;
        pinnedAt?: Date | SQL | null;
        archivedAt?: Date | SQL | null;
      } = {};
      if (body.title !== undefined) {
        updates.title = body.title;
        updates.updatedAt = new Date();
      }
      if (body.pinned !== undefined) {
        updates.pinnedAt = body.pinned ? sql`COALESCE(${threads.pinnedAt}, now())` : null;
      }
      if (body.archived !== undefined) {
        updates.archivedAt = body.archived ? sql`COALESCE(${threads.archivedAt}, now())` : null;
      }
      const [row] = await db
        .update(threads)
        .set(updates)
        .where(
          and(
            threadOwner(await threadActor(c, c.req.valid("param").agentId)),
            eq(threads.id, c.req.valid("param").threadId),
          ),
        )
        .returning(fields);
      if (!row) throw DomainError.notFound("errors.notFound");
      return c.json(dto(row), 200);
    },
  );
  router.openapi({ ...exportThread, middleware: runtime.protect(chatPolicy) }, async (c) => {
    const id = c.req.valid("param").threadId;
    const currentOwner = await threadActor(c, c.req.valid("param").agentId);
    const [row] = await db
      .select({ id: threads.id, title: threads.title, updatedAt: threads.updatedAt })
      .from(threads)
      .where(and(threadOwner(currentOwner), eq(threads.id, id)))
      .limit(1);
    if (!row) throw DomainError.notFound("errors.notFound");

    const store = createChatPersistence({
      db,
      redis,
      prefix,
      owner: currentOwner,
      storage: runtime.objectStorage,
      onError: reportAgentStoreError,
    });
    const rawMessages = await store.persistence.stores.messages.loadThread(id);
    const selections = collectTranscriptAttachmentSelections(rawMessages);
    const visibleFiles =
      selections.length > 0 && runtime.fileStorage.isConfigured
        ? await db.transaction(async (tx) => {
            const actor = await currentAttachmentActor(tx, runtime, {
              userId: currentOwner.userId,
              sessionId: c.get("auth")?.sessionId,
              apiKeyId: currentOwner.apiKeyId,
            });
            if (!actor) return new Map<string, Map<number, schema.FileRow>>();
            return visibleMessageFiles(
              tx,
              actor,
              {
                threadId: id,
                agentId: currentOwner.agentId,
                apiKeyId: currentOwner.apiKeyId,
                enableDemoModules: runtime.enableDemoModules,
              },
              selections,
            );
          })
        : new Map<string, Map<number, schema.FileRow>>();

    const markdown = renderThreadMarkdown({
      thread: row,
      rawMessages,
      visibleFiles,
      preferences: getRequestPreferences(c),
    });

    return c.body(markdown, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": buildThreadMarkdownDisposition(row),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
  });
  router.openapi(
    { ...remove, middleware: runtime.protect({ ...chatPolicy, audit: "me:agent:delete" }) },
    async (c) => {
      const id = c.req.valid("param").threadId;
      const store = createChatPersistence({
        db,
        redis,
        prefix,
        owner: await threadActor(c, c.req.valid("param").agentId),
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
