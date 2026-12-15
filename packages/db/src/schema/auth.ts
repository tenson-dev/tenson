import type { Locale } from "@workspace/shared/i18n";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { sysDepartments } from "./departments";

export const sysUsers = pgTable(
  "sys_users",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    username: text("username").notNull(),
    passwordHash: text("password_hash").notNull(),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    banned: boolean("banned").notNull().default(false),
    banReason: text("ban_reason"),
    deptId: bigint("dept_id", { mode: "number" }).references(() => sysDepartments.id, {
      onDelete: "restrict",
    }),
    phoneEncrypted: text("phone_encrypted"),
    phoneHash: text("phone_hash"),
    locale: text("locale").$type<Locale>(),
    timezone: text("timezone"),
    createdBy: text("created_by").references((): AnyPgColumn => sysUsers.id, {
      onDelete: "set null",
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sys_users_active_username_uidx")
      .on(sql`lower(${table.username})`)
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("sys_users_active_email_uidx")
      .on(sql`lower(${table.email})`)
      .where(sql`${table.deletedAt} IS NULL`),
    index("sys_users_deleted_at_idx")
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    index("sys_users_dept_id_idx").on(table.deptId),
    index("sys_users_created_by_idx").on(table.createdBy),
    index("sys_users_phone_hash_idx")
      .on(table.phoneHash)
      .where(sql`${table.phoneHash} IS NOT NULL`),
  ],
);

export const sysPasswordHistory = pgTable(
  "sys_password_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    passwordHash: text("password_hash").notNull(),
  },
  (table) => [index("sys_password_history_user_id_idx").on(table.userId, table.id)],
);

export const sysSessions = pgTable(
  "sys_sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    impersonatedBy: text("impersonated_by").references(() => sysUsers.id, {
      onDelete: "cascade",
    }),
    impersonatorSessionId: text("impersonator_session_id").references(
      (): AnyPgColumn => sysSessions.id,
      { onDelete: "cascade" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_sessions_user_id_idx").on(table.userId),
    index("sys_sessions_user_id_expires_at_idx").on(table.userId, table.expiresAt),
    index("sys_sessions_impersonated_by_idx")
      .on(table.impersonatedBy)
      .where(sql`${table.impersonatedBy} IS NOT NULL`),
    index("sys_sessions_impersonator_session_id_idx")
      .on(table.impersonatorSessionId)
      .where(sql`${table.impersonatorSessionId} IS NOT NULL`),
    index("sys_sessions_expires_at_idx").on(table.expiresAt),
  ],
);

export const sysPasswordResetTokens = pgTable(
  "sys_password_reset_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_password_reset_tokens_user_id_idx").on(table.userId),
    index("sys_password_reset_tokens_expires_at_idx").on(table.expiresAt),
  ],
);
