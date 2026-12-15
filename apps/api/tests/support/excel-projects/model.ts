import type { Database } from "@workspace/db";
import { getPermissionCodes, type ExportBizType, type PermissionCode } from "@workspace/shared";
import { sql } from "drizzle-orm";
import { bigint, boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Only this isolated host extends the code-owned catalog. No declaration merging or global mutation.
export const projectPermissions = {
  import: "example:project:import" as PermissionCode,
  update: "example:project:update" as PermissionCode,
  export: "example:project:export" as PermissionCode,
};
export const projectBizType = "projects" as ExportBizType;
export const permissionCodes = [
  ...getPermissionCodes({ includeDemoModules: true }),
  ...Object.values(projectPermissions),
];

export const projects = pgTable("test_excel_projects", {
  id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  code: text().notNull().unique(),
  name: text().notNull(),
  remark: text(),
  deptId: bigint("dept_id", { mode: "number" }).notNull(),
  createdBy: text("created_by").notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull().defaultNow(),
  version: bigint({ mode: "bigint" }).notNull().default(1n),
  deleted: boolean().notNull().default(false),
  reference: text().unique(),
  priority: integer().notNull().default(1),
  enabled: boolean().notNull().default(true),
  source: text().notNull().default("internal"),
});

export async function createProjectTable(db: Database) {
  // Track every writer, including another connection that does not use the import definition.
  await db.execute(sql`
    CREATE TABLE test_excel_projects (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      code text NOT NULL UNIQUE, name text NOT NULL, remark text,
      dept_id bigint NOT NULL REFERENCES sys_departments(id),
      created_by text NOT NULL REFERENCES sys_users(id),
      updated_at timestamptz NOT NULL DEFAULT now(), version bigint NOT NULL DEFAULT 1,
      deleted boolean NOT NULL DEFAULT false, reference text UNIQUE,
      priority integer NOT NULL DEFAULT 1, enabled boolean NOT NULL DEFAULT true,
      source text NOT NULL DEFAULT 'internal'
    );
    CREATE FUNCTION track_project_version() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.version = OLD.version + 1;
        NEW.updated_at = clock_timestamp();
        RETURN NEW;
      END
    $$;
    CREATE TRIGGER project_version BEFORE UPDATE ON test_excel_projects
      FOR EACH ROW EXECUTE FUNCTION track_project_version();
  `);
}
