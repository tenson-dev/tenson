import {
  type Database,
  FILE_DATA_SCOPE_COLS,
  schema,
  toContainsLikePattern,
  withDataScope,
} from "@tenson/db";
import {
  type AuthzSnapshot,
  type FileAssociationStatus,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  type MANAGED_FILE_BIZ_TYPE_VALUES,
  PERMISSIONS,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  isNotNull,
  isNull,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { timestampRange } from "../../lib/http/timestamp";
import {
  type AttachmentRegistry,
  attachmentReferenceSummary,
  hasAttachmentReference,
  visibleAttachmentReferences,
} from "../attachments/references";
import type { FileDetail, ListFilesQuery, ListFilesResponse } from "./schema";

const { sysFiles: files, sysUsers: users, sysDepartments: departments } = schema;

function managedFile(db: Database, actor: AuthzSnapshot, readableReference: SQL) {
  const standalone = eq(files.bizType, FILE_BIZ_TYPES.STANDALONE);
  // A standalone file stays visible within its own Data Scope even when every
  // business reference is private. Only global absence means "unlinked".
  const linked = hasAttachmentReference(db);
  const status = sql<FileAssociationStatus>`case when ${linked} then 'linked' else 'unlinked' end`;
  const canDownload = hasPermissions(
    actor.permissions,
    actor.isSuperAdmin,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  );
  const canDelete = hasPermissions(
    actor.permissions,
    actor.isSuperAdmin,
    PERMISSIONS.SYSTEM_FILE_DELETE,
  );
  return {
    status,
    columns: {
      id: files.id,
      bizType: sql<(typeof MANAGED_FILE_BIZ_TYPE_VALUES)[number]>`${files.bizType}`.as("biz_type"),
      expiresAt: files.expiresAt,
      originalName: files.originalName,
      mimeType: files.mimeType,
      sizeBytes: files.sizeBytes,
      uploaderName: users.name,
      uploaderArchived: sql<boolean>`${users.deletedAt} IS NOT NULL`.as("uploader_archived"),
      createdAt: files.createdAt,
      associationStatus: status.as("association_status"),
      canDelete: sql<boolean>`${canDelete} and ${standalone} and not ${linked}`.as("can_delete"),
      canDownload: sql<boolean>`${canDownload} and ${or(standalone, readableReference)}`.as(
        "can_download",
      ),
    },
    visible: and(
      eq(files.status, FILE_STATUSES.READY),
      // A Standalone File with a deletion timestamp has already left file management.
      // Only a temporary Business Attachment can remain visible until a future deadline.
      or(isNull(files.expiresAt), and(not(standalone), gt(files.expiresAt, new Date()))),
      or(
        withDataScope(FILE_DATA_SCOPE_COLS, actor, standalone),
        and(
          eq(files.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
          or(
            readableReference,
            and(
              actor.isSuperAdmin ? undefined : eq(files.createdBy, actor.userId),
              isNotNull(files.expiresAt),
              not(linked),
            ),
          ),
        ),
      ),
    ),
  };
}

export async function listFiles(
  db: Database,
  actor: AuthzSnapshot,
  input: ListFilesQuery,
  locale: Locale,
  registry: AttachmentRegistry,
  enableDemoModules = false,
): Promise<ListFilesResponse> {
  const { page, pageSize, keyword, bizType, fileType, associationStatus, startAt, endBefore } =
    input;
  const pattern = keyword && toContainsLikePattern(keyword);
  const visible = visibleAttachmentReferences(registry, db, actor, enableDemoModules);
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

  const file = managedFile(db, actor, isNotNull(reference.recordNo));
  const matches = db
    .select({
      ...file.columns,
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
        file.visible,
        bizType && eq(files.bizType, bizType),
        pattern
          ? or(ilike(files.originalName, pattern), ilike(reference.recordNo, pattern))
          : undefined,
        associationStatus && eq(file.status, associationStatus),
        fileType && eq(sql`lower(right(${files.originalName}, ${fileType.length}))`, fileType),
        timestampRange(files.createdAt, { startAt, endBefore }),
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
  return {
    page,
    pageSize,
    total,
    items: rows.map(({ reference, ...row }) => {
      const summary = reference && attachmentReferenceSummary(registry, reference, locale);
      return {
        ...row,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        reference: summary && { entityName: summary.entityName, recordNo: summary.recordNo },
      };
    }),
  };
}

export async function getFileDetail(
  db: Database,
  actor: AuthzSnapshot,
  fileId: number,
  locale: Locale,
  registry: AttachmentRegistry,
  enableDemoModules = false,
): Promise<FileDetail> {
  const visible = visibleAttachmentReferences(registry, db, actor, enableDemoModules);
  const file = managedFile(db, actor, isNotNull(visible.recordNo));
  const rows = await db
    .select({
      metadata: { ...file.columns, deptName: departments.name },
      reference: {
        entityType: visible.entityType,
        recordNo: visible.recordNo,
        field: visible.field,
      },
    })
    .from(files)
    .innerJoin(users, eq(files.createdBy, users.id))
    .innerJoin(departments, eq(files.deptId, departments.id))
    .leftJoin(visible, eq(visible.fileId, files.id))
    .where(and(eq(files.id, fileId), file.visible))
    .orderBy(visible.entityType, visible.recordNo, visible.field);
  const first = rows[0];
  if (!first) throw DomainError.notFound("errors.fileRecordNotFound");
  const references = rows.flatMap(({ reference }) =>
    reference ? [attachmentReferenceSummary(registry, reference, locale)] : [],
  );
  return {
    ...first.metadata,
    expiresAt: first.metadata.expiresAt?.toISOString() ?? null,
    createdAt: first.metadata.createdAt.toISOString(),
    references,
    referenceCount: references.length,
  };
}
