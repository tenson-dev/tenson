import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { ltree } from "../custom-types/ltree";

export const sysDepartments = pgTable(
  "sys_departments",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    parentId: bigint("parent_id", { mode: "number" }).references(
      (): AnyPgColumn => sysDepartments.id,
      { onDelete: "restrict" },
    ),
    name: text("name").notNull(),
    path: ltree("path").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_departments_path_gist_idx").using("gist", table.path),
    uniqueIndex("sys_departments_path_uidx").on(table.path),
    index("sys_departments_parent_id_idx").on(table.parentId),
    uniqueIndex("sys_departments_single_root_idx")
      .on(sql`(1)`)
      .where(sql`${table.parentId} IS NULL`),
    check("sys_departments_status_chk", sql`${table.status} IN ('active', 'disabled')`),
  ],
);

export type DepartmentRow = typeof sysDepartments.$inferSelect;
export type NewDepartmentRow = typeof sysDepartments.$inferInsert;
