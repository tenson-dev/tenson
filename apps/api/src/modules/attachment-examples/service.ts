import { type Database, isDeptInDataScope, schema } from "@workspace/db";
import type { AuthzSnapshot } from "@workspace/shared";
import { eq } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { readAttachments, syncAttachments } from "../attachments/service";
import { attachmentExample } from "./definition";
import type { CreateAttachmentExample, UpdateAttachmentExample } from "./schema";

const records = schema.attachmentExamples;
const summary = { id: records.id, recordNo: records.recordNo };

export function createAttachmentExampleService(db: Database) {
  return {
    async create({ recordNo, ...fields }: CreateAttachmentExample, actor: AuthzSnapshot) {
      const { deptId } = actor;
      if (deptId === null) throw DomainError.forbidden("errors.recordDepartmentRequired");
      const { record, before } = await db.transaction(async (tx) => {
        if (!(await isDeptInDataScope(tx, actor, deptId, { allowOwnDeptForSelf: true }))) {
          throw DomainError.forbidden("errors.recordOutsideDataScope");
        }
        const [record] = await tx
          .insert(records)
          .values({ recordNo, deptId, createdBy: actor.userId })
          .returning(summary);
        if (!record) throw new Error("Failed to create attachment example");
        const before = await syncAttachments(
          tx,
          attachmentExample,
          String(record.id),
          fields,
          actor,
        );
        return { record, before };
      });
      recordAuditDiff({ before, after: { ...record, ...fields } });
      return record;
    },

    async update(recordNo: string, fields: UpdateAttachmentExample, actor: AuthzSnapshot) {
      const { record, before } = await db.transaction(async (tx) => {
        const [record] = await tx
          .select(summary)
          .from(records)
          .where(attachmentExample.inScope(actor, eq(records.recordNo, recordNo)))
          .for("update");
        if (!record) throw DomainError.notFound("errors.notFound");
        const before = await syncAttachments(
          tx,
          attachmentExample,
          String(record.id),
          fields,
          actor,
        );
        return { record, before };
      });
      recordAuditDiff({ before: { ...record, ...before }, after: { ...record, ...fields } });
      return record;
    },

    async remove(recordNo: string, actor: AuthzSnapshot) {
      const emptyFields = Object.fromEntries(
        Object.keys(attachmentExample.fields).map((key) => [key, []]),
      );
      const { record, before } = await db.transaction(async (tx) => {
        const [record] = await tx
          .delete(records)
          .where(attachmentExample.inScope(actor, eq(records.recordNo, recordNo)))
          .returning(summary);
        if (!record) throw DomainError.notFound("errors.notFound");
        const before = await syncAttachments(
          tx,
          attachmentExample,
          String(record.id),
          emptyFields,
          actor,
        );
        return { record, before };
      });
      recordAuditDiff({ before: { ...record, ...before }, after: emptyFields });
      return record;
    },

    async get(recordNo: string, actor: AuthzSnapshot) {
      const [record] = await db
        .select(summary)
        .from(records)
        .where(attachmentExample.inScope(actor, eq(records.recordNo, recordNo)));
      if (!record) throw DomainError.notFound("errors.notFound");
      const attachments = await readAttachments(db, attachmentExample, [String(record.id)]);
      const byField = Object.groupBy(attachments, (link) => link.field);
      return {
        ...record,
        body: byField.body?.map(({ file }) => file) ?? [],
        supplements: byField.supplements?.map(({ file }) => file) ?? [],
      };
    },
  };
}
