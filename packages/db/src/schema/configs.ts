import { bigint, boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";

export const sysConfigs = pgTable(
  "sys_configs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    configKey: text("config_key").notNull().unique(),
    name: text("name").notNull(),
    configValue: text("config_value").notNull(),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    remark: text("remark"),
    updatedBy: text("updated_by").references(() => sysUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("sys_configs_updated_by_idx").on(table.updatedBy)],
);

export type SystemConfigRow = typeof sysConfigs.$inferSelect;
export type NewSystemConfigRow = typeof sysConfigs.$inferInsert;
