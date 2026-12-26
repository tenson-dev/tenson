import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";

export const storageObjectCategories = [
  "managed",
  "grace_period",
  "orphan",
  "retained",
  "unmanaged",
] as const;
type Summary = Record<(typeof storageObjectCategories)[number], { count: number; bytes: number }>;

export const sysStorageInspections = pgTable(
  "sys_storage_inspections",
  {
    id: uuid("id").primaryKey(),
    status: text("status", { enum: ["pending", "running", "completed", "failed"] })
      .notNull()
      .default("pending"),
    triggeredBy: text("triggered_by").references(() => sysUsers.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    summary: jsonb("summary").$type<Summary>(),
    truncated: boolean("truncated").notNull().default(false),
    pendingCleanup: integer("pending_cleanup"),
    quarantined: integer("quarantined"),
    orphanSample: jsonb("orphan_sample")
      .$type<{ key: string; sizeBytes: number; lastModified: string }[]>()
      .notNull()
      .default([]),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sys_storage_inspections_created_idx").on(t.createdAt, t.id),
    check(
      "sys_storage_inspections_status_chk",
      sql`${t.status} in ('pending','running','completed','failed')`,
    ),
    check("sys_storage_inspections_sample_chk", sql`jsonb_array_length(${t.orphanSample}) <= 1000`),
  ],
);
