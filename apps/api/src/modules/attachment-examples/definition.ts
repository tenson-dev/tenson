import { type DbSelectable, schema, withDataScope } from "@workspace/db";
import {
  ATTACHMENT_EXAMPLE_FIELDS,
  type AuthzSnapshot,
  hasPermissions,
  PERMISSIONS,
} from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { type SQL, sql } from "drizzle-orm";

import { createApiTranslator } from "../../lib/i18n";

const records = schema.attachmentExamples;

export const attachmentExample = {
  entityType: "attachment_example",
  fields: ATTACHMENT_EXAMPLE_FIELDS,
  readPermission: PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
  createPermission: PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
  updatePermission: PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE,
  deletePermission: PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE,
  inScope(actor: AuthzSnapshot, ...predicates: SQL[]) {
    return withDataScope(records, actor, ...predicates);
  },
  visibleRecords(db: DbSelectable, actor: AuthzSnapshot) {
    const canRead = hasPermissions(actor.permissions, actor.isSuperAdmin, this.readPermission);
    return db
      .select({
        entityId: sql<string>`${records.id}::text`.as("visible_record_id"),
        recordNo: records.recordNo,
      })
      .from(records)
      .where(canRead ? this.inScope(actor) : sql`false`)
      .as("visible_records");
  },
  summary(recordNo: string, locale: Locale) {
    const t = createApiTranslator(locale);
    return {
      entityName: t("attachmentExample.name"),
      recordNo,
      fieldNames: {
        body: t("attachmentExample.body"),
        supplements: t("attachmentExample.supplements"),
      } satisfies Record<keyof typeof ATTACHMENT_EXAMPLE_FIELDS, string>,
      detailPath: `/examples/attachments?recordNo=${encodeURIComponent(recordNo)}`,
    };
  },
} as const;
