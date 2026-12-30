import { createRoute, z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";
import {
  KNOWLEDGE_FILES,
  knowledgeChunkSchema,
  knowledgeDocumentErrors,
  knowledgeSearchSchema,
  knowledgeResultSchema,
  FILE_SELECTION_PERMISSIONS,
  PERMISSIONS,
  type PermissionCode,
} from "@tenson/shared";
import { and, eq } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { paginationQueryFields } from "../../../lib/http/list-query";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthzContext } from "../../../middlewares/auth";
import { listFileCandidates } from "../../attachments/candidates";
import { candidateQuerySchema, fileCandidatesSchema } from "../../attachments/schema";
import { boundAgents } from "../definitions/access";
import { knowledgeScope } from "./access";
import { documentService } from "./documents";
import { searchKnowledge } from "./search";
import { knowledgeService } from "./service";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const params = z.object({ id: z.coerce.number().int().positive() });
const fields = z.strictObject({
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().max(1024),
  deptId: z.int().positive(),
  allowedRoleIds: z.array(z.int().positive()),
});
const body = requiredJsonBody(fields);
export type KnowledgeFields = z.output<typeof fields>;
const base = fields
  .extend({
    id: z.int(),
    status: z.enum(["ready", "needs_reindex"]),
    documentCount: z.int().nonnegative(),
    chunkCount: z.int().nonnegative(),
    boundAgents,
  })
  .openapi("KnowledgeBase");
const choice = z.object({ id: z.int(), name: z.string() });
const saved = jsonResponse("Saved", z.object({ id: z.int() }));
const deleted = jsonResponse("Deleted", z.object({ deleted: z.literal(true) }));
const list = createRoute({
  method: "get",
  path: "/api/agents/knowledge",
  tags,
  summary: "List Knowledge Bases",
  responses: { 200: jsonResponse("Knowledge Bases", z.array(base)), ...errors },
});
const options = createRoute({
  method: "get",
  path: "/api/agents/knowledge/options",
  tags,
  summary: "List knowledge options",
  description: "List Knowledge Base settings choices",
  responses: {
    200: jsonResponse(
      "Choices",
      z
        .object({
          departments: z.array(choice),
          roles: z.array(choice),
          knowledgeReady: z.boolean(),
          embeddingModelName: z.string().nullable(),
          rerankModelName: z.string().nullable(),
          defaults: z.object({
            retrievalTopK: z.int(),
            minScore: z.number().nullable(),
          }),
        })
        .openapi("KnowledgeOptions"),
    ),
    ...errors,
  },
});
const knowledgeRuntime = createRoute({
  method: "get",
  path: "/api/agents/settings/knowledge-runtime",
  tags,
  summary: "Get knowledge runtime",
  description: "Read Knowledge Base search and parser configuration",
  responses: {
    200: jsonResponse(
      "Knowledge runtime",
      z
        .strictObject({
          ftsEngine: z.enum(["builtin", "regconfig", "pg_bigm", "pgroonga"]),
          ftsConfig: z.string().nullable(),
          parserConfigured: z.boolean(),
          parserMode: z.enum(["fallback", "always"]),
        })
        .openapi("KnowledgeRuntime"),
    ),
    ...errorResponses(401, 403, 429),
  },
});
const create = createRoute({
  method: "post",
  path: "/api/agents/knowledge",
  tags,
  summary: "Create knowledge base",
  request: { body },
  responses: { 201: saved, ...errors },
});
const update = createRoute({
  method: "put",
  path: "/api/agents/knowledge/{id}",
  tags,
  summary: "Update knowledge base",
  request: { params, body },
  responses: { 200: saved, ...errors },
});
const remove = createRoute({
  method: "delete",
  path: "/api/agents/knowledge/{id}",
  tags,
  summary: "Delete knowledge base",
  request: { params },
  responses: { 200: deleted, ...errors },
});
const docParams = params.extend({ documentId: z.coerce.number().int().positive() });
const document = z
  .object({
    id: z.int(),
    fileId: z.int(),
    name: z.string(),
    status: z.enum(["pending", "processing", "ready", "failed", "revoked"]),
    chunkCount: z.int(),
    error: z.enum(knowledgeDocumentErrors).nullable(),
    embeddingFingerprint: z.string().nullable(),
  })
  .openapi("KnowledgeDocument");
const chunk = z.object(knowledgeChunkSchema.shape).openapi("KnowledgeChunk");
const accepted = jsonResponse("Indexing scheduled", z.object({ accepted: z.int() }));
const docs = createRoute({
  method: "get",
  path: "/api/agents/knowledge/{id}/documents",
  tags,
  summary: "List indexed documents",
  request: { params },
  responses: { 200: jsonResponse("Documents", z.array(document)), ...errors },
});
const add = createRoute({
  method: "post",
  path: "/api/agents/knowledge/{id}/documents",
  tags,
  summary: "Import Standalone Files",
  request: {
    params,
    body: requiredJsonBody(
      z.object({ fileIds: z.array(z.int().positive()).min(1).max(KNOWLEDGE_FILES.maxFiles) }),
    ),
  },
  responses: { 202: accepted, ...errors },
});
const rebuild = createRoute({
  method: "post",
  path: "/api/agents/knowledge/{id}/rebuild",
  tags,
  summary: "Rebuild knowledge base",
  request: { params },
  responses: { 202: accepted, ...errors },
});
const retry = createRoute({
  method: "post",
  path: "/api/agents/knowledge/{id}/documents/{documentId}/retry",
  tags,
  summary: "Reindex document",
  request: { params: docParams },
  responses: { 202: accepted, ...errors },
});
const discard = createRoute({
  method: "delete",
  path: "/api/agents/knowledge/{id}/documents/{documentId}",
  tags,
  summary: "Remove document",
  request: { params: docParams },
  responses: { 200: deleted, ...errors },
});
const preview = createRoute({
  method: "get",
  path: "/api/agents/knowledge/{id}/documents/{documentId}/chunks",
  tags,
  summary: "Preview Knowledge Chunks",
  request: { params: docParams, query: z.object(paginationQueryFields(10)) },
  responses: {
    200: jsonResponse("Chunks", z.object({ items: z.array(chunk), total: z.int() })),
    ...errors,
  },
});
const candidates = createRoute({
  method: "get",
  path: "/api/agents/knowledge/{id}/candidates",
  tags,
  summary: "List eligible Standalone Files",
  request: { params, query: candidateQuerySchema },
  responses: { 200: jsonResponse("Files", fileCandidatesSchema), ...errors },
});
const search = createRoute({
  method: "post",
  path: "/api/agents/knowledge/{id}/search",
  tags,
  summary: "Test Knowledge Base retrieval",
  request: { params, body: requiredJsonBody(knowledgeSearchSchema) },
  responses: {
    200: jsonResponse(
      "Ranked Knowledge Chunks",
      z.object(knowledgeResultSchema.shape).openapi("KnowledgeSearchResult"),
    ),
    ...errors,
    ...errorResponses(402, 503),
  },
});
export const knowledgeRouteContracts = [
  search,
  candidates,
  list,
  options,
  knowledgeRuntime,
  create,
  update,
  remove,
  docs,
  add,
  rebuild,
  retry,
  discard,
  preview,
];

export function createKnowledgeRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = knowledgeService(runtime.db);
  const read = runtime.protect({
    permission: PERMISSIONS.AGENT_KNOWLEDGE_LIST,
    blockImpersonation: true,
  });
  const write = (action: PermissionCode) =>
    runtime.protect({
      permission: action,
      blockImpersonation: true,
      audit: { action, omitRequestBody: true },
    });
  router.openapi({ ...list, middleware: read }, async (c) =>
    c.json(await service.list(requireAuthzContext(c)), 200),
  );
  router.openapi({ ...options, middleware: read }, async (c) =>
    c.json(await service.options(requireAuthzContext(c)), 200),
  );
  router.openapi(
    {
      ...knowledgeRuntime,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_SETTING_READ,
        blockImpersonation: true,
      }),
    },
    (c) => {
      const fts = runtime.knowledgeFts;
      return c.json(
        {
          ftsEngine: fts?.engine ?? "builtin",
          ftsConfig: fts?.engine === "regconfig" ? fts.config : null,
          parserConfigured: runtime.knowledgeIndex?.parserConfigured ?? false,
          parserMode: runtime.knowledgeIndex?.parserMode ?? "fallback",
        },
        200,
      );
    },
  );
  router.openapi({ ...create, middleware: write(PERMISSIONS.AGENT_KNOWLEDGE_CREATE) }, async (c) =>
    c.json(await service.save(requireAuthzContext(c), c.req.valid("json")), 201),
  );
  router.openapi({ ...update, middleware: write(PERMISSIONS.AGENT_KNOWLEDGE_UPDATE) }, async (c) =>
    c.json(
      await service.save(requireAuthzContext(c), c.req.valid("json"), c.req.valid("param").id),
      200,
    ),
  );
  router.openapi({ ...remove, middleware: write(PERMISSIONS.AGENT_KNOWLEDGE_DELETE) }, async (c) =>
    c.json(await service.remove(requireAuthzContext(c), c.req.valid("param").id), 200),
  );
  router.openapi(
    {
      ...candidates,
      middleware: runtime.protect({
        permission: [PERMISSIONS.AGENT_KNOWLEDGE_UPDATE, ...FILE_SELECTION_PERMISSIONS],
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const bases = schema.agentKnowledgeBases;
      if (
        !(await runtime.db.$count(
          bases,
          and(knowledgeScope(actor), eq(bases.id, c.req.valid("param").id)),
        ))
      )
        throw DomainError.notFound("errors.notFound");
      return c.json(
        await listFileCandidates(runtime.db, actor, KNOWLEDGE_FILES, c.req.valid("query")),
        200,
      );
    },
  );
  const documents = documentService(runtime);
  const change = write(PERMISSIONS.AGENT_KNOWLEDGE_UPDATE);
  router.openapi({ ...docs, middleware: read }, async (c) =>
    c.json(await documents.list(requireAuthzContext(c), c.req.valid("param").id), 200),
  );
  router.openapi({ ...add, middleware: change }, async (c) =>
    c.json(
      await documents.index(requireAuthzContext(c), c.req.valid("param").id, c.get("apiKeyId"), {
        kind: "import",
        ...c.req.valid("json"),
      }),
      202,
    ),
  );
  router.openapi({ ...rebuild, middleware: change }, async (c) =>
    c.json(
      await documents.index(requireAuthzContext(c), c.req.valid("param").id, c.get("apiKeyId"), {
        kind: "rebuild",
      }),
      202,
    ),
  );
  router.openapi({ ...retry, middleware: change }, async (c) => {
    const { id, documentId } = c.req.valid("param");
    return c.json(
      await documents.index(requireAuthzContext(c), id, c.get("apiKeyId"), {
        kind: "retry",
        documentId,
      }),
      202,
    );
  });
  router.openapi(
    { ...discard, middleware: write(PERMISSIONS.AGENT_KNOWLEDGE_DELETE) },
    async (c) => {
      const { id, documentId } = c.req.valid("param");
      return c.json(await documents.remove(requireAuthzContext(c), id, documentId), 200);
    },
  );
  router.openapi({ ...preview, middleware: read }, async (c) => {
    const { id, documentId } = c.req.valid("param");
    const { page, pageSize } = c.req.valid("query");
    c.header("Cache-Control", "private, no-store");
    return c.json(
      await documents.preview(requireAuthzContext(c), id, documentId, page, pageSize),
      200,
    );
  });
  router.openapi({ ...search, middleware: read }, async (c) => {
    c.header("Cache-Control", "private, no-store");
    const actor = requireAuthzContext(c);
    return c.json(
      await searchKnowledge(
        runtime,
        actor,
        c.req.valid("param").id,
        c.req.valid("json"),
        { userId: actor.userId, apiKeyId: c.get("apiKeyId"), sessionId: c.get("auth")?.sessionId },
        c.req.raw.signal,
      ),
      200,
    );
  });
  return router;
}
