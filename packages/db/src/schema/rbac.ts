import { DATA_SCOPE_VALUES, PERMISSION_TYPE_VALUES } from "@workspace/shared";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";
import { sysDepartments } from "./departments";

export const dataScopeEnum = pgEnum("data_scope_enum", DATA_SCOPE_VALUES);
export const permissionTypeEnum = pgEnum("permission_type_enum", PERMISSION_TYPE_VALUES);

export const sysRoles = pgTable(
  "sys_roles",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    dataScope: dataScopeEnum("data_scope").notNull().default("SELF"),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("sys_roles_status_chk", sql`${table.status} IN ('active', 'disabled')`)],
);

export const sysPermissions = pgTable(
  "sys_permissions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    parentId: bigint("parent_id", { mode: "number" }).references(
      (): AnyPgColumn => sysPermissions.id,
      { onDelete: "cascade" },
    ),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    type: permissionTypeEnum("type").notNull(),
    routeKey: text("route_key"),
    icon: text("icon"),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [index("sys_permissions_parent_id_idx").on(table.parentId)],
);

export const sysUserRoles = pgTable(
  "sys_user_roles",
  {
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    roleId: bigint("role_id", { mode: "number" })
      .notNull()
      .references(() => sysRoles.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.roleId] }),
    index("sys_user_roles_role_id_idx").on(table.roleId),
  ],
);

export const sysRolePermissions = pgTable(
  "sys_role_permissions",
  {
    roleId: bigint("role_id", { mode: "number" })
      .notNull()
      .references(() => sysRoles.id, { onDelete: "cascade" }),
    permissionId: bigint("permission_id", { mode: "number" })
      .notNull()
      .references(() => sysPermissions.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.roleId, table.permissionId] }),
    index("sys_role_permissions_permission_id_idx").on(table.permissionId),
  ],
);

export const sysRoleDepartments = pgTable(
  "sys_role_departments",
  {
    roleId: bigint("role_id", { mode: "number" })
      .notNull()
      .references(() => sysRoles.id, { onDelete: "cascade" }),
    deptId: bigint("dept_id", { mode: "number" })
      .notNull()
      .references(() => sysDepartments.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.roleId, table.deptId] }),
    index("sys_role_departments_dept_id_idx").on(table.deptId),
  ],
);

export type RoleRow = typeof sysRoles.$inferSelect;
export type PermissionRow = typeof sysPermissions.$inferSelect;
