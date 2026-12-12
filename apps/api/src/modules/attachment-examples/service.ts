import { type Database, isDeptInDataScope, schema } from "@workspace/db";
import type { AuthzSnapshot } from "@workspace/shared";
import { eq } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { attachFiles, readAttachments } from "../attachments/service";
import { attachmentExample } from "./definition";
import type { CreateAttachmentExample } from "./schema";

const records = schema.attachmentExamples;
const summary = { id: records.id, recordNo: records.recordNo };

export function createAttachmentExampleService(db: Database) {
  return {
    async create({ recordNo, ...fields }: CreateAttachmentExample, actor: AuthzSnapshot) {
      const { deptId } = actor;
      if (deptId === null) throw DomainError.forbidden("errors.recordDepartmentRequired");
      const created = await db.transaction(async (tx) => {
        if (!(await isDeptInDataScope(tx, actor, deptId, { allowOwnDeptForSelf: true }))) {
          throw DomainError.forbidden("errors.recordOutsideDataScope");
        }
        const [record] = await tx
          .insert(records)
          .values({ recordNo, deptId, createdBy: actor.userId })
          .returning(summary);
        if (!record) throw new Error("Failed to create attachment example");
        await attachFiles(tx, attachmentExample, String(record.id), fields, actor);
        return record;
      });
      recordAuditDiff({
        before: Object.fromEntries(Object.keys(fields).map((field) => [field, []])),
        after: { ...created, ...fields },
      });
      return created;
    },

    async get(recordNo: string, actor: AuthzSnapshot) {
      const [record] = await db
        .select(summary)
        .from(records)
        .where(attachmentExample.inScope(actor, eq(records.recordNo, recordNo)));
      if (!record) throw DomainError.notFound("errors.notFound");
      const attachments = await readAttachments(db, attachmentExample, [String(record.id)]);
      return { ...record, supplements: attachments.map(({ file }) => file) };
    },
  };
}
