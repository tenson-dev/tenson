import type { PermissionCode } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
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
    passwordHash: text("password_hash"),
    serviceAccount: boolean("service_account").notNull().default(false),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    banned: boolean("banned").notNull().default(false),
    bannedAt: timestamp("banned_at", { withTimezone: true }),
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
    index("sys_users_banned_at_idx")
      .on(table.bannedAt)
      .where(sql`${table.bannedAt} IS NOT NULL`),
    uniqueIndex("sys_users_active_username_uidx")
      .on(sql`lower(${table.username})`)
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("sys_users_active_email_uidx")
      .on(sql`lower(${table.email})`)
      .where(sql`${table.deletedAt} IS NULL`),
    index("sys_users_deleted_at_idx")
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    check(
      "sys_users_service_account_no_password_chk",
      sql`NOT ${table.serviceAccount} OR ${table.passwordHash} IS NULL`,
    ),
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

export const sysUserIdentities = pgTable(
  "sys_user_identities",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sys_user_identities_provider_subject_uidx").on(
      table.provider,
      table.issuer,
      table.subject,
    ),
    uniqueIndex("sys_user_identities_user_provider_uidx").on(
      table.userId,
      table.provider,
      table.issuer,
    ),
  ],
);

export const sysApiKeys = pgTable(
  "sys_api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    permissions: text("permissions").array().$type<PermissionCode[]>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastUsedIp: text("last_used_ip"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("sys_api_keys_user_id_idx").on(table.userId)],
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
    reauthenticatedIdentityId: text("reauthenticated_identity_id").references(
      () => sysUserIdentities.id,
      { onDelete: "set null" },
    ),
    reauthenticatedAt: timestamp("reauthenticated_at", { withTimezone: true }),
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
    index("sys_sessions_reauthenticated_identity_idx").on(table.reauthenticatedIdentityId),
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

export const sysMfaTotp = pgTable("sys_mfa_totp", {
  userId: text("user_id")
    .primaryKey()
    .references(() => sysUsers.id, { onDelete: "cascade" }),
  secretEncrypted: text("secret_encrypted").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  lastUsedCounter: bigint("last_used_counter", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sysMfaWebauthnCredentials = pgTable(
  "sys_mfa_webauthn_credentials",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull().unique(),
    publicKey: text("public_key").notNull(),
    counter: bigint("counter", { mode: "number" }).notNull().default(0),
    transports: text("transports").array(),
    deviceType: text("device_type").notNull().default("singleDevice"),
    backedUp: boolean("backed_up").notNull().default(false),
    name: text("name").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_mfa_webauthn_credentials_user_id_idx").on(table.userId),
    check(
      "sys_mfa_webauthn_credentials_device_type_chk",
      sql`${table.deviceType} IN ('singleDevice', 'multiDevice')`,
    ),
    check("sys_mfa_webauthn_credentials_counter_chk", sql`${table.counter} >= 0`),
  ],
);

export const sysMfaRecoveryCodes = pgTable(
  "sys_mfa_recovery_codes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sys_mfa_recovery_codes_user_code_uidx").on(table.userId, table.codeHash),
    index("sys_mfa_recovery_codes_user_unused_idx")
      .on(table.userId)
      .where(sql`${table.usedAt} IS NULL`),
  ],
);

export const sysMfaChallenges = pgTable(
  "sys_mfa_challenges",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    webauthnChallenge: text("webauthn_challenge"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_mfa_challenges_user_id_idx").on(table.userId),
    index("sys_mfa_challenges_expires_at_idx").on(table.expiresAt),
    check(
      "sys_mfa_challenges_purpose_chk",
      sql`${table.purpose} IN ('login', 'webauthn_register')`,
    ),
  ],
);
