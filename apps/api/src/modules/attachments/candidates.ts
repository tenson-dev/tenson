import {
  type Database,
  FILE_DATA_SCOPE_COLS,
  schema,
  matchesKeyword,
  withDataScope,
} from "@workspace/db";
import {
  ALLOWED_UPLOAD_MIME_EXTENSIONS,
  type AttachmentFieldRule,
  type AuthzSnapshot,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
} from "@workspace/shared";
import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { CandidateQuery } from "./schema";

const { sysFiles: files, sysUsers: users } = schema;

export async function listFileCandidates(
  db: Database,
  actor: AuthzSnapshot,
  rule: AttachmentFieldRule,
  { page, pageSize, keyword, fileType }: CandidateQuery,
) {
  if (!rule.allowFileSelection) throw DomainError.badRequest("errors.invalidAttachmentSelection");
  // Presign stores normalized MIME types. Match each type to its own extensions
  // so both the page and total exclude files the field cannot save.
  const formats = Object.entries(ALLOWED_UPLOAD_MIME_EXTENSIONS).flatMap(([mime, extensions]) =>
    extensions
      .filter((ext) => rule.allowedExtensions.includes(ext) && (!fileType || fileType === ext))
      .map((ext) =>
        and(
          eq(files.mimeType, mime),
          eq(sql`lower(right(${files.originalName}, ${ext.length}))`, ext),
        ),
      ),
  );
  if (!formats.length) return { page, pageSize, items: [], total: 0 };

  const matches = db
    .select({
      id: files.id,
      originalName: files.originalName,
      mimeType: files.mimeType,
      sizeBytes: files.sizeBytes,
      uploaderName: users.name,
      uploaderArchived: sql<boolean>`${users.deletedAt} IS NOT NULL`,
      createdAt: files.createdAt,
    })
    .from(files)
    .innerJoin(users, eq(files.createdBy, users.id))
    .where(
      withDataScope(
        FILE_DATA_SCOPE_COLS,
        actor,
        eq(files.bizType, FILE_BIZ_TYPES.STANDALONE),
        eq(files.status, FILE_STATUSES.READY),
        isNull(files.expiresAt),
        gt(files.sizeBytes, 0),
        lte(files.sizeBytes, Math.min(rule.maxSizeBytes, DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES)),
        or(...formats),
        matchesKeyword(keyword, files.originalName),
      ),
    );
  const [total, rows] = await Promise.all([
    db.$count(matches.as("candidate_files")),
    matches
      .orderBy(desc(files.createdAt), desc(files.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return {
    page,
    pageSize,
    total,
    items: rows.map((row) => ({
      ...row,
      uploaderArchived: Boolean(row.uploaderArchived),
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
