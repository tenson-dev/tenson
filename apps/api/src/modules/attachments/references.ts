import { type DatabaseTransaction, type DbSelectable, schema } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { and, eq, exists, inArray, type SQL, sql } from "drizzle-orm";
import type { SubqueryWithSelection } from "drizzle-orm/pg-core";

const { sysAttachments: links } = schema;

export interface AttachmentEntityRegistration {
  readonly entityType: string;
  readonly detailPath: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly demoOnly?: boolean;
  readonly visibleFields?: (actor: AuthzSnapshot, field: typeof links.field) => SQL;
  readonly visibleRecords: (
    db: DbSelectable,
    actor: AuthzSnapshot,
  ) => SubqueryWithSelection<
    {
      entityId: SQL.Aliased<string>;
      recordNo: SQL.Aliased<string>;
    },
    "visible_records"
  >;
  readonly summary: (
    recordNo: string,
    locale: Locale,
  ) => {
    readonly entityName: string;
    readonly recordNo: string;
    readonly fieldNames: Readonly<Record<string, string>>;
  };
}

export interface AttachmentRegistry {
  readonly entities: readonly AttachmentEntityRegistration[];
  // Dependent references cannot grant visibility or extend a Business Attachment's lifetime.
  readonly dependents: readonly {
    entityType: string;
    remove: (tx: DatabaseTransaction, fileIds: number[]) => Promise<void>;
  }[];
}

/** Lifecycle decisions count all references, including those outside the current Data Scope. */
export function hasAttachmentReference(db: DbSelectable) {
  return exists(
    db.select({ id: links.fileId }).from(links).where(eq(links.fileId, schema.sysFiles.id)),
  );
}

export interface AttachmentTarget {
  readonly entityType: string;
  readonly recordNo: string;
  readonly field: string;
}

/** The file manager and download checks must resolve the same visible business records. */
export function visibleAttachmentReferences(
  { entities, dependents }: AttachmentRegistry,
  db: DbSelectable,
  actor: AuthzSnapshot,
  enableDemoModules = false,
  fileIds?: number[],
) {
  const activeEntities = entities.filter(
    (entity) =>
      !dependents.some(({ entityType }) => entityType === entity.entityType) &&
      (enableDemoModules || !entity.demoOnly),
  );
  if (activeEntities.length === 0) {
    return db
      .select({
        fileId: links.fileId,
        entityType: links.entityType,
        entityId: links.entityId,
        recordNo: sql<string>`''`.as("visible_record_no"),
        field: links.field,
      })
      .from(links)
      .where(sql`false`)
      .as("visible_attachments");
  }
  return activeEntities
    .map((entity) => {
      const records = entity.visibleRecords(db, actor);
      return db
        .select({
          fileId: links.fileId,
          entityType: links.entityType,
          entityId: links.entityId,
          recordNo: records.recordNo,
          field: links.field,
        })
        .from(links)
        .innerJoin(records, eq(records.entityId, links.entityId))
        .where(
          and(
            eq(links.entityType, entity.entityType),
            inArray(links.field, Object.keys(entity.fields)),
            entity.visibleFields?.(actor, links.field),
            fileIds && inArray(links.fileId, fileIds),
          ),
        )
        .$dynamic();
    })
    .reduce((result, query) => result.unionAll(query))
    .as("visible_attachments");
}

/** Accept rows from visibleAttachmentReferences only. */
export function attachmentReferenceSummary(
  { entities }: AttachmentRegistry,
  reference: AttachmentTarget,
  locale: Locale,
) {
  const entity = entities.find(({ entityType }) => entityType === reference.entityType);
  if (!entity || !Object.hasOwn(entity.fields, reference.field))
    throw new Error("Unregistered attachment reference");
  const { fieldNames, ...record } = entity.summary(reference.recordNo, locale);
  return { ...record, fieldName: fieldNames[reference.field]!, detailPath: entity.detailPath };
}
