import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import {
  type AuthzSnapshot,
  type FileAssociationStatus,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  PERMISSIONS,
} from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { and, asc, desc, eq, gt, gte, ilike, isNotNull, lt, not, or, sql } from "drizzle-orm";

import { timestampParam } from "../../lib/timestamp";
import {
  attachmentReferenceSummary,
  hasAttachmentReference,
  visibleAttachmentReferences,
} from "../attachments/references";
import type { ListFilesQuery, ListFilesResponse } from "./schema";

const { sysFiles: files, sysUsers: users } = schema;

export async function listFiles(
  db: Database,
  actor: AuthzSnapshot,
  input: ListFilesQuery,
  locale: Locale,
): Promise<ListFilesResponse> {
  const { page, pageSize, keyword, fileType, associationStatus, startAt, endBefore } = input;
  const pattern = keyword && toContainsLikePattern(keyword);
  const visible = visibleAttachmentReferences(db, actor);
  // Pick one readable record per file before pagination. A matching record number
  // takes priority so searching a shared file shows the record that matched.
  const reference = db
    .select({
      entityType: visible.entityType,
      field: visible.field,
      recordNo: visible.recordNo,
    })
    .from(visible)
    .where(eq(visible.fileId, files.id))
    .orderBy(
      ...(pattern ? [desc(ilike(visible.recordNo, pattern))] : []),
      visible.entityType,
      visible.recordNo,
      visible.field,
    )
    .limit(1)
    .as("file_reference");

  const now = new Date();
  const status = sql<FileAssociationStatus>`case
    when ${isNotNull(reference.recordNo)} then 'linked'
    when ${gt(files.expiresAt, now)} then 'unlinked'
    else 'pending_cleanup' end`;
  const matches = db
    .select({
      id: files.id,
      originalName: files.originalName,
      sizeBytes: files.sizeBytes,
      uploaderName: users.name,
      createdAt: files.createdAt,
      associationStatus: status.as("association_status"),
      expiresAt: files.expiresAt,
      reference: {
        entityType: reference.entityType,
        recordNo: reference.recordNo,
        field: reference.field,
      },
    })
    .from(files)
    .innerJoin(users, eq(files.createdBy, users.id))
    .leftJoinLateral(reference, sql`true`)
    .where(
      and(
        eq(files.status, FILE_STATUSES.READY),
        eq(files.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
        or(
          isNotNull(reference.recordNo),
          // A missing visible record can also mean every reference is private.
          and(
            actor.isSuperAdmin ? undefined : eq(files.createdBy, actor.userId),
            isNotNull(files.expiresAt),
            not(hasAttachmentReference(db)),
          ),
        ),
        pattern
          ? or(ilike(files.originalName, pattern), ilike(reference.recordNo, pattern))
          : undefined,
        associationStatus && eq(status, associationStatus),
        fileType && eq(sql`lower(right(${files.originalName}, ${fileType.length}))`, fileType),
        startAt ? gte(files.createdAt, timestampParam(startAt)) : undefined,
        endBefore ? lt(files.createdAt, timestampParam(endBefore)) : undefined,
      ),
    );
  const order = input.sortOrder === "asc" ? asc : desc;
  const [total, rows] = await Promise.all([
    db.$count(matches.as("matching_files")),
    matches
      .orderBy(order(files.createdAt), order(files.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  const canDownload = hasPermissions(
    actor.permissions,
    actor.isSuperAdmin,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  );
  return {
    page,
    pageSize,
    total,
    items: rows.map(({ reference, expiresAt, ...row }) => {
      const summary = reference && attachmentReferenceSummary(reference, locale);
      return {
        ...row,
        createdAt: row.createdAt.toISOString(),
        reference: summary && { entityName: summary.entityName, recordNo: summary.recordNo },
        canDownload: !!reference && canDownload && (expiresAt === null || expiresAt > now),
      };
    }),
  };
}
