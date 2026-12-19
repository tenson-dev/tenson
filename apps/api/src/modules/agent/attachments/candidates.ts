import { z } from "@hono/zod-openapi";
import type { AttachmentInputs } from "@workspace/agent/server";
import { matchesKeyword, schema } from "@workspace/db";
import {
  AGENT_CANDIDATE_EXTENSIONS,
  AGENT_CANDIDATE_SOURCES,
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  hasPermissions,
  attachmentFactsSchema,
  messageAttachmentSchema,
  agentDocumentKind,
  agentAudioContainer,
  filePreviewKind,
  FILE_STATUSES,
  FILE_STATUS_VALUES,
  invalidAttachmentSchema,
  validateUploadFileMeta,
} from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";

import { createApiTranslator } from "../../../lib/i18n";
import type { ApiRuntime } from "../../../lib/runtime";
import { readableChatFiles } from "../../attachments/chat";
import {
  candidateQuerySchema,
  fileCandidateSchema,
  fileCandidatesSchema,
} from "../../attachments/schema";
import { lockAttachmentFiles } from "../../attachments/service";
import { agentDraftFilter, type AgentDraftScope } from "../../storage/agent-draft";
import { uploadLimits } from "../../storage/content";
import { fileProbes, needsProbe, requestProbes, type Probe } from "../../storage/probes";
import { pdfMode, pdfTransport } from "./pdf";
import type { AttachmentIdentity } from "./references";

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
    probeStatus: z.enum([
      "not_required",
      "missing",
      "pending",
      "running",
      "passed",
      "rejected",
      "failed",
    ]),
    facts: attachmentFactsSchema.nullable(),
    canSend: z.boolean(),
    reasonCode: invalidAttachmentSchema.shape.code
      .extract([
        "PROBE_PENDING",
        "PROBE_FAILED",
        "PIXEL_LIMIT",
        "NO_TEXT_LAYER",
        "PAGE_LIMIT",
        "CHARACTER_LIMIT",
        "INVALID_DOCUMENT",
        "INVALID_IMAGE",
        "NO_AUDIO_TRACK",
        "DURATION_LIMIT",
        "INVALID_MEDIA",
        "TRANSCRIPTION_UNAVAILABLE",
        "UNSUPPORTED_FORMAT",
        "SIZE_LIMIT",
        "MODEL_UNSUPPORTED",
        "SCAN_PENDING",
      ])
      .nullable(),
    processingMode: z.enum([
      ...messageAttachmentSchema.shape.kind.options,
      "pdfText",
      "pdfInline",
      "pdfFile",
    ]),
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
  inputs: AttachmentInputs,
) {
  const limits = uploadLimits(FILE_BIZ_TYPES.AGENT_ATTACHMENT, deploymentLimit);
  if (file.sizeBytes > limits.maxSizeBytes) return "SIZE_LIMIT";
  const valid = validateUploadFileMeta({
    fileName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    ...limits,
  });
  if (!valid.ok) return "UNSUPPORTED_FORMAT";
  if (attachmentKind(file.mimeType) === "image" && !inputs.image) return "MODEL_UNSUPPORTED";
  if (agentAudioContainer(file.mimeType) && !inputs.transcription)
    return "TRANSCRIPTION_UNAVAILABLE";
  return null;
}

export function attachmentKind(mimeType: string): z.output<typeof messageAttachmentSchema>["kind"] {
  if (agentAudioContainer(mimeType)) return "audio";
  const preview = filePreviewKind(mimeType);
  return preview === "image" || preview === "pdf" ? preview : agentDocumentKind(mimeType);
}

export function candidateStatus(
  file: Pick<schema.FileRow, "id" | "originalName" | "mimeType" | "sizeBytes">,
  deploymentLimit: number,
  inputs: AttachmentInputs,
  probe?: Probe,
  fileStatus: schema.FileRow["status"] = FILE_STATUSES.READY,
): z.output<typeof attachmentStatusSchema> {
  const probeStatus = needsProbe(file.mimeType) ? (probe?.status ?? "missing") : "not_required";
  const pdf = probe?.facts?.kind === "pdf" ? probe.facts : undefined;
  const processingMode = pdf
    ? pdfMode(pdfTransport(file.sizeBytes, pdf, inputs.pdf))
    : attachmentKind(file.mimeType);
  const reasonCode =
    fileStatus === FILE_STATUSES.PENDING_SCAN
      ? "SCAN_PENDING"
      : (fileRestriction(file, deploymentLimit, inputs) ??
        probe?.reasonCode ??
        (processingMode === "pdfText" && !pdf?.textPages.length ? "NO_TEXT_LAYER" : null) ??
        (probeStatus === "not_required" || probeStatus === "passed" ? null : "PROBE_PENDING"));
  return {
    fileId: file.id,
    fileStatus,
    probeStatus,
    facts: probe?.facts ?? null,
    canSend: fileStatus === FILE_STATUSES.READY && reasonCode === null,
    processingMode,
    reasonCode,
  };
}

export async function checkChatCandidates(
  runtime: ApiRuntime,
  actor: AuthzSnapshot,
  scope: AgentDraftScope,
  fileIds: number[],
  inputs: AttachmentInputs,
  requester?: AttachmentIdentity,
) {
  const { db, enableDemoModules } = runtime;
  const limit = runtime.fileStorage.maxUploadSizeBytes;
  return db.transaction(async (tx) => {
    // Only an explicit selection can request work. Polling may also include
    // drafts owned by this credential, which are never candidates for reuse.
    if (requester) await lockAttachmentFiles(tx, fileIds);
    const drafts =
      !requester &&
      hasPermissions(actor.permissions, actor.isSuperAdmin, AGENT_ATTACHMENT_UPLOAD_PERMISSIONS)
        ? and(
            agentDraftFilter(tx, actor, scope),
            gt(files.expiresAt, sql`clock_timestamp()`),
            inArray(files.status, ["pending", "pending_scan", "ready"]),
          )
        : undefined;
    const rows = await tx
      .select({
        id: files.id,
        originalName: files.originalName,
        mimeType: files.mimeType,
        sizeBytes: files.sizeBytes,
        status: files.status,
      })
      .from(files)
      .where(
        and(
          inArray(files.id, fileIds),
          or(drafts, readableChatFiles(tx, actor, { ...scope, enableDemoModules }, fileIds)),
        ),
      );
    if (requester) {
      const requested = rows.filter(
        (file) => needsProbe(file.mimeType) && !fileRestriction(file, limit, inputs),
      );
      await requestProbes(
        tx,
        requested.map((file) => file.id),
        { ...requester, agentId: scope.agentId, threadId: scope.threadId },
      );
    }
    const facts = await fileProbes(
      tx,
      rows.map((row) => row.id),
    );
    const allowed = new Map(
      rows.map((row) => [
        row.id,
        candidateStatus(row, limit, inputs, facts.get(row.id), row.status),
      ]),
    );
    return fileIds.map(
      (fileId) => allowed.get(fileId) ?? { fileId, reasonCode: "UNAVAILABLE" as const },
    );
  });
}

export async function listChatCandidates(
  runtime: ApiRuntime,
  actor: AuthzSnapshot,
  scope: AgentDraftScope,
  { page, pageSize, keyword, source: origin, fileType }: z.output<typeof chatCandidateQuery>,
  locale: Locale,
  inputs: AttachmentInputs,
): Promise<z.output<typeof chatCandidates>> {
  const t = createApiTranslator(locale);
  const { total, rows, facts } = await runtime.db.transaction(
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
      return {
        rows,
        total,
        facts: await fileProbes(
          tx,
          rows.map((row) => row.id),
        ),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return {
    page,
    pageSize,
    total,
    items: rows.map((file) => {
      const status = candidateStatus(
        file,
        runtime.fileStorage.maxUploadSizeBytes,
        inputs,
        facts.get(file.id),
      );
      return {
        ...file,
        ...status,
        createdAt: file.createdAt.toISOString(),
        restriction: status.reasonCode ? t(`chatFileRestriction.${status.reasonCode}`) : null,
      };
    }),
  };
}
