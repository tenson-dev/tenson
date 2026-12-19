import { z } from "@hono/zod-openapi";
import { matchesKeyword, schema } from "@workspace/db";
import {
  AGENT_CANDIDATE_EXTENSIONS,
  AGENT_CANDIDATE_SOURCES,
  type AuthzSnapshot,
  agentDocumentKind,
  documentProcessingMode,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  FILE_STATUS_VALUES,
  invalidAttachmentSchema,
  validateUploadFileMeta,
} from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { and, desc, eq, sql } from "drizzle-orm";

import { createApiTranslator } from "../../../lib/i18n";
import type { ApiRuntime } from "../../../lib/runtime";
import { readableChatFiles } from "../../attachments/chat";
import {
  candidateQuerySchema,
  fileCandidateSchema,
  fileCandidatesSchema,
} from "../../attachments/schema";
import type { AgentDraftScope } from "../../storage/agent-draft";
import { uploadLimits } from "../../storage/content";

const { sysFiles: files, sysUsers: users } = schema;
const source = z.enum(AGENT_CANDIDATE_SOURCES);
export const chatCandidateQuery = candidateQuerySchema.extend({
  source: source.optional(),
  fileType: z.enum(AGENT_CANDIDATE_EXTENSIONS).optional(),
});

export const attachmentStatusSchema = z
  .object({
    fileId: z.int().positive(),
    fileStatus: z.enum(FILE_STATUS_VALUES),
    probeStatus: z.literal("not_required"),
    canSend: z.boolean(),
    reasonCode: invalidAttachmentSchema.shape.code.nullable(),
    processingMode: documentProcessingMode,
  })
  .openapi("AgentAttachmentStatus");

const chatCandidate = fileCandidateSchema
  .extend({
    ...attachmentStatusSchema.shape,
    source,
    restriction: z.string().nullable(),
  })
  .openapi("AgentAttachmentCandidate");
export const chatCandidates = z
  .object({
    ...fileCandidatesSchema.shape,
    items: z.array(chatCandidate),
  })
  .openapi("AgentAttachmentCandidates");

export function fileRestriction(
  file: Pick<schema.FileRow, "originalName" | "mimeType" | "sizeBytes">,
  deploymentLimit: number,
) {
  const limits = uploadLimits(FILE_BIZ_TYPES.AGENT_ATTACHMENT, deploymentLimit);
  if (file.sizeBytes > limits.maxSizeBytes) return "SIZE_LIMIT";
  const valid = validateUploadFileMeta({
    fileName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    ...limits,
  });
  return valid.ok ? null : "UNSUPPORTED_FORMAT";
}

function candidateStatus(
  file: Pick<schema.FileRow, "id" | "originalName" | "mimeType" | "sizeBytes">,
  deploymentLimit: number,
) {
  const reasonCode = fileRestriction(file, deploymentLimit);
  return {
    fileId: file.id,
    fileStatus: FILE_STATUSES.READY,
    probeStatus: "not_required",
    canSend: reasonCode === null,
    processingMode: agentDocumentKind(file.mimeType),
    reasonCode,
  } as const;
}

export async function checkChatCandidates(
  runtime: ApiRuntime,
  actor: AuthzSnapshot,
  scope: AgentDraftScope,
  fileIds: number[],
) {
  const { db, enableDemoModules } = runtime;
  const rows = await db
    .select({
      id: files.id,
      originalName: files.originalName,
      mimeType: files.mimeType,
      sizeBytes: files.sizeBytes,
    })
    .from(files)
    .where(readableChatFiles(db, actor, { ...scope, enableDemoModules }, fileIds));
  const allowed = new Map(
    rows.map((row) => [row.id, candidateStatus(row, runtime.fileStorage.maxUploadSizeBytes)]),
  );
  return fileIds.map(
    (fileId) => allowed.get(fileId) ?? { fileId, reasonCode: "UNAVAILABLE" as const },
  );
}

export async function listChatCandidates(
  runtime: ApiRuntime,
  actor: AuthzSnapshot,
  scope: AgentDraftScope,
  { page, pageSize, keyword, source: origin, fileType }: z.output<typeof chatCandidateQuery>,
  locale: Locale,
): Promise<z.output<typeof chatCandidates>> {
  const t = createApiTranslator(locale);
  const { total, rows } = await runtime.db.transaction(
    async (tx) => {
      const matches = tx
        .select({
          id: files.id,
          originalName: files.originalName,
          mimeType: files.mimeType,
          sizeBytes: files.sizeBytes,
          source: sql<z.output<typeof source>>`${files.bizType}`.as("source"),
          uploaderName: users.name,
          uploaderArchived: sql<boolean>`${users.deletedAt} IS NOT NULL`.as("uploader_archived"),
          createdAt: files.createdAt,
        })
        .from(files)
        .innerJoin(users, eq(files.createdBy, users.id))
        .where(
          and(
            readableChatFiles(tx, actor, {
              ...scope,
              enableDemoModules: runtime.enableDemoModules,
            }),
            matchesKeyword(keyword, files.originalName),
            origin && eq(files.bizType, origin),
            fileType && eq(sql`lower(right(${files.originalName}, ${fileType.length}))`, fileType),
          ),
        );
      const total = await tx.$count(matches.as("matching_files"));
      const rows = await matches
        .orderBy(desc(files.createdAt), desc(files.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return { rows, total };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return {
    page,
    pageSize,
    total,
    items: rows.map((file) => {
      const status = candidateStatus(file, runtime.fileStorage.maxUploadSizeBytes);
      return {
        ...file,
        ...status,
        createdAt: file.createdAt.toISOString(),
        restriction: status.reasonCode ? t(`chatFileRestriction.${status.reasonCode}`) : null,
      };
    }),
  };
}
