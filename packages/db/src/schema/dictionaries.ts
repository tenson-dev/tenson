import { DICT_TAG_VARIANT_VALUES } from "@workspace/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const sysDictTypes = pgTable(
  "sys_dict_types",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    remark: text("remark"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("sys_dict_types_status_chk", sql`${table.status} IN ('active', 'disabled')`)],
);

export const sysDictData = pgTable(
  "sys_dict_data",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    dictTypeId: bigint("dict_type_id", { mode: "number" })
      .notNull()
      .references(() => sysDictTypes.id, { onDelete: "restrict" }),
    label: text("label").notNull(),
    value: text("value").notNull(),
    tagVariant: text("tag_variant", { enum: DICT_TAG_VARIANT_VALUES }).notNull().default("default"),
    sortOrder: integer("sort_order").notNull().default(0),
    isDefault: boolean("is_default").notNull().default(false),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    remark: text("remark"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sys_dict_data_type_value_uidx").on(table.dictTypeId, table.value),
    uniqueIndex("sys_dict_data_single_default_uidx")
      .on(table.dictTypeId)
      .where(sql`${table.isDefault} = true`),
    check("sys_dict_data_status_chk", sql`${table.status} IN ('active', 'disabled')`),
    check(
      "sys_dict_data_tag_variant_chk",
      sql`${table.tagVariant} IN ('default', 'secondary', 'success', 'warning', 'destructive', 'info')`,
    ),
  ],
);

export type DictTypeRow = typeof sysDictTypes.$inferSelect;
export type NewDictTypeRow = typeof sysDictTypes.$inferInsert;
export type DictItemRow = typeof sysDictData.$inferSelect;
export type NewDictItemRow = typeof sysDictData.$inferInsert;
