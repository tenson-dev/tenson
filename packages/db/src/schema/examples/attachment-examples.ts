import { bigint, index, pgTable, text } from "drizzle-orm/pg-core";

import { sysUsers } from "../auth";
import { sysDepartments } from "../departments";

/**
 * Optional demo/example table for the attachment showcase module.
 * Imported via `@workspace/db/examples` so production core schemas remain clean.
 */
export const attachmentExamples = pgTable(
  "example_attachment_records",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    recordNo: text("record_no").notNull().unique(),
    deptId: bigint("dept_id", { mode: "number" })
      .notNull()
      .references(() => sysDepartments.id, { onDelete: "restrict" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "restrict" }),
  },
  (table) => [
    index("example_attachment_records_dept_id_idx").on(table.deptId),
    index("example_attachment_records_created_by_idx").on(table.createdBy),
  ],
);
