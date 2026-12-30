import { createRoute, z } from "@hono/zod-openapi";
import { ChatRejected } from "@tenson/agent/server";
import {
  agentAttachmentIds,
  normalizeUploadMimeType,
  AGENT_ATTACHMENT_MAX_FILES,
  AGENT_ATTACHMENT_MIME_EXTENSIONS,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  ERROR_CODES,
  FILE_BIZ_TYPES,
  AGENT_ATTACHMENT_READ_PERMISSIONS,
} from "@tenson/shared";
import type { Context } from "hono";

import { DomainError } from "../../../lib/errors";
import { getRequestPreferences } from "../../../lib/http/i18n";
import {
  type AppBindings,
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthzContext } from "../../../middlewares/auth";
import {
  fileDownloadUrlResponseSchema,
  filePreviewUrlResponseSchema,
  presignUploadBodySchema,
  presignUploadResponseSchema,
} from "../../storage/schema";
import { chatConfig, resolveAgent } from "../definitions/access";
import { assertModelOverrideAllowed, type AgentModelSource } from "../models/runtime";
import { attachmentModelQuery } from "../models/schema";
import { chatPolicy, threadParams } from "../route";
import {
  attachmentStatusSchema as statusSchema,
  attachmentKind,
  chatCandidateQuery,
  chatCandidates,
  checkChatCandidates,
  listChatCandidates,
} from "./candidates";
import { agentDraft, agentDraftPolicy } from "./draft";
import { pdfMode } from "./media/pdf";
import {
  attachmentUploadStatus,
  previewCandidate,
  requireAttachmentThread,
  signMessageFiles,
  signPreviews,
} from "./service";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429, 503);
const attachmentParams = threadParams.extend({ fileId: z.coerce.number().int().positive() });
const processingMode = statusSchema.shape.processingMode;
const candidates = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/candidates",
  tags,
  summary: "List attachment candidates",
  description: "Find readable originals available for a conversation",
  request: { params: threadParams, query: chatCandidateQuery.extend(attachmentModelQuery.shape) },
  responses: { 200: jsonResponse("Available files", chatCandidates), ...errors },
});
const selectionRequest = {
  query: attachmentModelQuery,
  params: threadParams,
  body: requiredJsonBody(z.strictObject({ attachmentIds: agentAttachmentIds })),
};
const availability = z.array(
  z.union([
    statusSchema,
    z.object({ fileId: z.int().positive(), reasonCode: z.literal("UNAVAILABLE") }),
  ]),
);
const checkCandidates = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/candidates/check",
  tags,
  summary: "Check attachment candidates",
  description: "Check selected originals without creating references",
  request: selectionRequest,
  responses: {
    200: jsonResponse("Current availability in selection order", availability),
    202: jsonResponse("Inspection in progress", availability),
    ...errors,
  },
});
const batchStatus = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/status",
  tags,
  summary: "Get attachment statuses",
  description: "Read selected files and draft status without starting inspections",
  request: selectionRequest,
  responses: {
    200: jsonResponse("Current availability in selection order", availability),
    ...errors,
  },
});
const candidatePreview = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/candidates/{fileId}/preview-url",
  tags,
  summary: "Preview candidate attachment",
  description: "Preview an available file before sending a message",
  request: { params: attachmentParams },
  responses: {
    200: jsonResponse("Short-lived candidate preview", filePreviewUrlResponseSchema),
    ...errors,
  },
});
const capabilities = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/capabilities",
  tags,
  summary: "Get attachment capabilities",
  description: "Get attachment limits and formats for a conversation",
  request: { params: threadParams, query: attachmentModelQuery },
  responses: {
    200: jsonResponse(
      "Available attachment formats",
      z
        .object({
          maxFiles: z.number().int().positive(),
          maxSizeBytes: z.number().int().positive(),
          formats: z.array(
            z.object({
              mimeType: z.string(),
              extensions: z.array(z.string()),
              processingMode,
            }),
          ),
        })
        .openapi("AgentAttachmentCapabilities"),
    ),
    ...errors,
  },
});
const presign = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/presign-upload",
  tags,
  summary: "Presign attachment upload",
  description: "Reserve a private upload for one conversation",
  request: {
    params: threadParams,
    query: attachmentModelQuery,
    body: requiredJsonBody(
      presignUploadBodySchema.omit({ bizType: true }).strict().openapi("AgentAttachmentUpload"),
    ),
  },
  responses: {
    201: jsonResponse("Presigned upload metadata", presignUploadResponseSchema),
    ...errors,
  },
});
const confirm = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/confirm",
  tags,
  summary: "Confirm attachment upload",
  description: "Check an uploaded conversation draft and request any required scan",
  request: { params: attachmentParams, query: attachmentModelQuery },
  responses: { 200: jsonResponse("Confirmed attachment", statusSchema), ...errors },
});
const status = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/upload-status",
  tags,
  summary: "Get attachment upload status",
  description: "Get the current status of a conversation draft",
  request: { params: attachmentParams, query: attachmentModelQuery },
  responses: { 200: jsonResponse("Attachment availability", statusSchema), ...errors },
});

const messageTarget = z.object({ messageId: z.uuidv4() });
const previews = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/previews",
  tags,
  summary: "Get attachment previews",
  description: "Request short-lived previews for the ordered files of one message",
  request: {
    params: threadParams,
    body: requiredJsonBody(
      messageTarget
        .extend({ attachmentIds: agentAttachmentIds, original: z.boolean().optional() })
        .strict(),
    ),
  },
  responses: {
    200: jsonResponse(
      "Message file previews",
      z
        .array(
          z.object({
            fileId: z.int().positive(),
            previewUrl: z.url(),
            expiresAt: z.iso.datetime(),
          }),
        )
        .openapi("AgentAttachmentPreviews"),
    ),
    ...errors,
  },
});
const download = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/download-url",
  tags,
  summary: "Download attachment",
  description: "Download an original file through its message reference",
  request: { params: attachmentParams, query: messageTarget },
  responses: {
    200: jsonResponse("Short-lived original file URL", fileDownloadUrlResponseSchema),
    ...errors,
  },
});
export const agentAttachmentRouteContracts = [
  capabilities,
  candidates,
  candidatePreview,
  checkCandidates,
  batchStatus,
  presign,
  confirm,
  status,
  previews,
  download,
];

export function createAgentAttachmentRoute(
  runtime: ApiRuntime,
  loadInputs: AgentModelSource["loadAttachmentInputs"],
) {
  const router = createOpenAPIApp();
  const storage = runtime.fileStorage;
  async function inputsFor(
    config: ReturnType<typeof chatConfig>,
    { modelId, reasoningEffort }: z.output<typeof attachmentModelQuery>,
  ) {
    const override =
      modelId !== undefined || reasoningEffort !== undefined
        ? { modelId, reasoningEffort }
        : undefined;
    try {
      await assertModelOverrideAllowed(runtime.settings, override);
      return await loadInputs(override, config);
    } catch (error) {
      if (!(error instanceof ChatRejected)) throw error;
      if (error.status === 403) throw DomainError.forbidden("errors.forbidden");
      throw DomainError.badRequest("errors.agentModelSceneInvalid");
    }
  }
  const readPolicy = { ...chatPolicy, permission: AGENT_ATTACHMENT_READ_PERMISSIONS };
  const uploadPolicy = { ...chatPolicy, permission: AGENT_ATTACHMENT_UPLOAD_PERMISSIONS };
  async function access(c: Context<AppBindings>, threadId: string) {
    c.header("Cache-Control", "private, no-store");
    const actor = requireAuthzContext(c);
    const agent = await resolveAgent(runtime.db, actor, c.req.param("agentId")!);
    const draft = { agentId: agent.slug, threadId, apiKeyId: c.get("apiKeyId") ?? null };
    await requireAttachmentThread(runtime.db, actor, draft);
    if (!storage.isConfigured) {
      throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
    }
    const identity = {
      userId: actor.userId,
      sessionId: c.get("auth")?.sessionId,
      apiKeyId: c.get("apiKeyId"),
    };
    return { actor, draft, identity, config: chatConfig(agent) };
  }
  router.openapi(
    {
      ...capabilities,
      middleware: runtime.protect(readPolicy),
    },
    async (c) => {
      const { config } = await access(c, c.req.valid("param").threadId);
      const inputs = await inputsFor(config, c.req.valid("query"));
      const { maxSizeBytes } = agentDraftPolicy.limits(storage.maxUploadSizeBytes);
      return c.json(
        {
          maxFiles: AGENT_ATTACHMENT_MAX_FILES,
          maxSizeBytes,
          formats: Object.entries(AGENT_ATTACHMENT_MIME_EXTENSIONS)
            .filter(([mimeType]) => {
              const kind = attachmentKind(mimeType);
              return kind === "audio" ? !!inputs.transcription : kind !== "image" || !!inputs.image;
            })
            .map(
              ([mimeType, extensions]) =>
                ({
                  mimeType,
                  extensions: extensions.slice(),
                  processingMode:
                    mimeType === "application/pdf"
                      ? pdfMode(inputs.pdf, inputs.image)
                      : attachmentKind(mimeType),
                }) as const,
            ),
        },
        200,
      );
    },
  );
  router.openapi(
    {
      ...presign,
      middleware: runtime.protect({
        ...uploadPolicy,
        audit: { action: "agent:attachment:presign-upload", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { actor, draft, config } = await access(c, c.req.valid("param").threadId);
      const input = {
        ...c.req.valid("json"),
        bizType: FILE_BIZ_TYPES.AGENT_ATTACHMENT,
        draft: agentDraft(draft),
      } as const;
      const inputs = await inputsFor(config, c.req.valid("query"));
      const kind = attachmentKind(normalizeUploadMimeType(input.mimeType));
      if (kind === "audio" && !inputs.transcription)
        throw DomainError.badRequest("errors.attachmentTranscriptionMissing");
      if (kind === "image" && !inputs.image)
        throw DomainError.badRequest("errors.attachmentModelUnsupported");
      return c.json(await storage.createPresignedUpload(input, actor), 201);
    },
  );
  router.openapi(
    {
      ...confirm,
      middleware: runtime.protect({
        ...uploadPolicy,
        audit: { action: "agent:attachment:confirm-upload", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { fileId, threadId } = c.req.valid("param");
      const { actor, draft, config } = await access(c, threadId);
      const inputs = await inputsFor(config, c.req.valid("query"));
      return c.json(
        await attachmentUploadStatus(
          runtime,
          await storage.confirmUpload(fileId, actor, agentDraft(draft)),
          inputs,
        ),
        200,
      );
    },
  );
  router.openapi(
    {
      ...status,
      middleware: runtime.protect(uploadPolicy),
    },
    async (c) => {
      const { fileId, threadId } = c.req.valid("param");
      const { actor, draft, config } = await access(c, threadId);
      return c.json(
        await attachmentUploadStatus(
          runtime,
          await storage.getUploadStatus(fileId, actor, agentDraft(draft)),
          await inputsFor(config, c.req.valid("query")),
        ),
        200,
      );
    },
  );
  router.openapi(
    {
      ...checkCandidates,
      middleware: runtime.protect({
        ...readPolicy,
        audit: { action: "agent:attachment:check", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { actor, draft, identity, config } = await access(c, c.req.valid("param").threadId);
      const results = await checkChatCandidates(
        runtime,
        actor,
        draft,
        c.req.valid("json").attachmentIds,
        await inputsFor(config, c.req.valid("query")),
        identity,
      );
      return c.json(
        results,
        results.some((item) => item.reasonCode === "PROBE_PENDING") ? 202 : 200,
      );
    },
  );
  router.openapi({ ...batchStatus, middleware: runtime.protect(readPolicy) }, async (c) => {
    const { actor, draft, config } = await access(c, c.req.valid("param").threadId);
    return c.json(
      await checkChatCandidates(
        runtime,
        actor,
        draft,
        c.req.valid("json").attachmentIds,
        await inputsFor(config, c.req.valid("query")),
      ),
      200,
    );
  });
  router.openapi({ ...candidates, middleware: runtime.protect(readPolicy) }, async (c) => {
    const { actor, draft, config } = await access(c, c.req.valid("param").threadId);
    return c.json(
      await listChatCandidates(
        runtime,
        actor,
        draft,
        c.req.valid("query"),
        getRequestPreferences(c).locale,
        await inputsFor(config, c.req.valid("query")),
      ),
      200,
    );
  });
  router.openapi(
    {
      ...candidatePreview,
      middleware: runtime.protect({ ...readPolicy, audit: "agent:attachment:preview" }),
    },
    async (c) => {
      const { fileId, threadId } = c.req.valid("param");
      const { identity, draft } = await access(c, threadId);
      return c.json(await previewCandidate(runtime, identity, draft, fileId), 200);
    },
  );
  router.openapi(
    {
      ...previews,
      middleware: runtime.protect({
        ...readPolicy,
        audit: { action: "agent:attachment:preview", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { identity, draft } = await access(c, c.req.valid("param").threadId);
      const signed = await signPreviews(
        runtime,
        identity,
        draft,
        c.req.valid("json"),
        c.req.raw.signal,
      );
      return c.json(signed, 200);
    },
  );
  router.openapi(
    {
      ...download,
      middleware: runtime.protect({ ...readPolicy, audit: "agent:attachment:download" }),
    },
    async (c) => {
      const { fileId, threadId } = c.req.valid("param");
      const { identity, draft } = await access(c, threadId);
      const [signed] = await signMessageFiles(runtime, identity, draft, {
        messageId: c.req.valid("query").messageId,
        attachmentIds: [fileId],
      });
      return c.json(signed!, 200);
    },
  );
  return router;
}
