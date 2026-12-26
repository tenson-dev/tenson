import { type Database, type DbSelectable, isDeptInDataScope } from "@tenson/db";
import { attachmentExamples } from "@tenson/db/examples";
import { type AuthzSnapshot, hasPermissions } from "@tenson/shared";
import { eq } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { syncAttachments } from "../../lib/runtime/attachments";
import { recordAuditDiff } from "../../middlewares/audit";
import { listFileCandidates } from "../attachments/candidates";
import { readAttachments } from "../attachments/service";
import { attachmentExample } from "./definition";
import type {
  CreateAttachmentExample,
  ExampleCandidateQuery,
  UpdateAttachmentExample,
} from "./schema";

const records = attachmentExamples;
const summary = { id: records.id, recordNo: records.recordNo };

async function creationDepartment(db: DbSelectable, actor: AuthzSnapshot) {
  const { deptId } = actor;
  if (deptId === null) throw DomainError.forbidden("errors.recordDepartmentRequired");
  if (!(await isDeptInDataScope(db, actor, deptId, { allowOwnDeptForSelf: true }))) {
    throw DomainError.forbidden("errors.recordOutsideDataScope");
  }
  return deptId;
}

export function createAttachmentExampleService(db: Database) {
  return {
    async candidates(
      field: keyof typeof attachmentExample.fields,
      { recordNo, ...query }: ExampleCandidateQuery,
      actor: AuthzSnapshot,
    ) {
      const permission = recordNo
        ? attachmentExample.updatePermission
        : attachmentExample.createPermission;
      if (!hasPermissions(actor.permissions, actor.isSuperAdmin, permission)) {
        throw DomainError.forbidden("errors.forbidden");
      }
      if (recordNo) {
        const [record] = await db
          .select(summary)
          .from(records)
          .where(attachmentExample.inScope(actor, eq(records.recordNo, recordNo)));
        if (!record) throw DomainError.notFound("errors.notFound");
      } else {
        await creationDepartment(db, actor);
      }
      return listFileCandidates(db, actor, attachmentExample.fields[field], query);
    },

    async create({ recordNo, ...fields }: CreateAttachmentExample, actor: AuthzSnapshot) {
      const { record, before } = await db.transaction(async (tx) => {
        const deptId = await creationDepartment(tx, actor);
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
          "create",
        );
        return { record, before };
      });
      recordAuditDiff({ before, after: { ...record, ...fields } });
      return record;
    },

    async update(
      recordNo: string,
      { expected, ...fields }: UpdateAttachmentExample,
      actor: AuthzSnapshot,
    ) {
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
          { expected },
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
          "deleteRecord",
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
      const attachments = await readAttachments(db, attachmentExample, [String(record.id)], actor);
      const byField = Object.groupBy(attachments, (link) => link.field);
      const fields = Object.keys(
        attachmentExample.fields,
      ) as (keyof typeof attachmentExample.fields)[];
      const restrictedFields = fields.filter((field) => byField[field]?.some(({ file }) => !file));
      return {
        ...record,
        ...(restrictedFields.length && { restrictedFields }),
        body: byField.body?.flatMap(({ file }) => file ?? []) ?? [],
        supplements: byField.supplements?.flatMap(({ file }) => file ?? []) ?? [],
      };
    },
  };
}
