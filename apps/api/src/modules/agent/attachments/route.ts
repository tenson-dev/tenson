import { createRoute, z } from "@hono/zod-openapi";
import {
  agentAttachmentIds,
  agentDocumentKind,
  documentProcessingMode as processingMode,
  AGENT_ATTACHMENT_MAX_FILES,
  AGENT_ATTACHMENT_MIME_EXTENSIONS,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  ERROR_CODES,
  FILE_BIZ_TYPES,
  FILE_STATUS_VALUES,
  PERMISSIONS,
} from "@workspace/shared";
import type { Context } from "hono";

import { DomainError } from "../../../lib/errors";
import {
  type AppBindings,
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { requireAuthzContext } from "../../../middlewares/auth";
import { uploadLimits } from "../../storage/content";
import {
  fileDownloadUrlResponseSchema,
  presignUploadBodySchema,
  presignUploadResponseSchema,
} from "../../storage/schema";
import { agentId, chatPolicy, threadParams } from "../route";
import { attachmentUploadStatus, requireAttachmentThread, signMessageFiles } from "./service";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429, 503);
const attachmentParams = threadParams.extend({ fileId: z.coerce.number().int().positive() });
const statusSchema = z
  .object({
    fileId: z.number().int().positive(),
    fileStatus: z.enum(FILE_STATUS_VALUES),
    probeStatus: z.literal("not_required"),
    canSend: z.boolean(),
    reasonCode: z.literal("SCAN_PENDING").nullable(),
    processingMode,
  })
  .openapi("AgentAttachmentStatus");
const capabilities = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/capabilities",
  tags,
  summary: "Get attachment limits and formats for a conversation",
  request: { params: threadParams },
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
  summary: "Reserve a private upload for one conversation",
  request: {
    params: threadParams,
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
  summary: "Check an uploaded conversation draft and request any required scan",
  request: { params: attachmentParams },
  responses: { 200: jsonResponse("Confirmed attachment", statusSchema), ...errors },
});
const status = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/{fileId}/upload-status",
  tags,
  summary: "Get the current status of a conversation draft",
  request: { params: attachmentParams },
  responses: { 200: jsonResponse("Attachment availability", statusSchema), ...errors },
});

const messageTarget = z.object({ messageId: z.uuidv4() });
const previews = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/threads/{threadId}/attachments/previews",
  tags,
  summary: "Request short-lived previews for the ordered files of one message",
  request: {
    params: threadParams,
    body: requiredJsonBody(messageTarget.extend({ attachmentIds: agentAttachmentIds }).strict()),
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
  summary: "Download an original file through its message reference",
  request: { params: attachmentParams, query: messageTarget },
  responses: {
    200: jsonResponse("Short-lived original file URL", fileDownloadUrlResponseSchema),
    ...errors,
  },
});
export const agentAttachmentRouteContracts = [
  capabilities,
  presign,
  confirm,
  status,
  previews,
  download,
];

export function createAgentAttachmentRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const storage = runtime.fileStorage;
  const uploadPolicy = { ...chatPolicy, permission: AGENT_ATTACHMENT_UPLOAD_PERMISSIONS };
  async function access(c: Context<AppBindings>, threadId: string) {
    c.header("Cache-Control", "private, no-store");
    const actor = requireAuthzContext(c);
    const draft = { agentId, threadId, apiKeyId: c.get("apiKeyId") ?? null };
    await requireAttachmentThread(runtime.db, actor, draft);
    if (!storage.isConfigured) {
      throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
    }
    return { actor, draft };
  }
  router.openapi(
    {
      ...capabilities,
      middleware: runtime.protect({
        ...chatPolicy,
        permission: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
      }),
    },
    async (c) => {
      await access(c, c.req.valid("param").threadId);
      const { maxSizeBytes } = uploadLimits(
        FILE_BIZ_TYPES.AGENT_ATTACHMENT,
        storage.maxUploadSizeBytes,
      );
      return c.json(
        {
          maxFiles: AGENT_ATTACHMENT_MAX_FILES,
          maxSizeBytes,
          formats: Object.entries(AGENT_ATTACHMENT_MIME_EXTENSIONS).map(
            ([mimeType, extensions]) => ({
              mimeType,
              extensions: [...extensions],
              processingMode: agentDocumentKind(mimeType),
            }),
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
      const { actor, draft } = await access(c, c.req.valid("param").threadId);
      const input = {
        ...c.req.valid("json"),
        bizType: FILE_BIZ_TYPES.AGENT_ATTACHMENT,
        draft,
      } as const;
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
      const { actor, draft } = await access(c, threadId);
      return c.json(attachmentUploadStatus(await storage.confirmUpload(fileId, actor, draft)), 200);
    },
  );
  router.openapi(
    {
      ...status,
      middleware: runtime.protect(uploadPolicy),
    },
    async (c) => {
      const { fileId, threadId } = c.req.valid("param");
      const { actor, draft } = await access(c, threadId);
      return c.json(
        attachmentUploadStatus(await storage.getUploadStatus(fileId, actor, draft)),
        200,
      );
    },
  );
  const readPolicy = {
    ...chatPolicy,
    permission: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
  };
  router.openapi(
    {
      ...previews,
      middleware: runtime.protect({
        ...readPolicy,
        audit: { action: "agent:attachment:preview", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { actor, draft } = await access(c, c.req.valid("param").threadId);
      const signed = await signMessageFiles(runtime, actor, draft, c.req.valid("json"));
      return c.json(
        signed.map(({ fileId, downloadUrl, expiresAt }) => ({
          fileId,
          previewUrl: downloadUrl,
          expiresAt,
        })),
        200,
      );
    },
  );
  router.openapi(
    {
      ...download,
      middleware: runtime.protect({ ...readPolicy, audit: "agent:attachment:download" }),
    },
    async (c) => {
      const { fileId, threadId } = c.req.valid("param");
      const { actor, draft } = await access(c, threadId);
      const [signed] = await signMessageFiles(runtime, actor, draft, {
        messageId: c.req.valid("query").messageId,
        attachmentIds: [fileId],
      });
      return c.json(signed!, 200);
    },
  );
  return router;
}
