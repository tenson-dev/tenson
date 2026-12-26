import { randomUUID } from "node:crypto";

import { type Database, schema, seedRbacCore, type SeedRbacCoreResult } from "@tenson/db";
import { EXPORT_BIZ_TYPE_VALUES } from "@tenson/shared";
import { and, eq, isNull, or, sql } from "drizzle-orm";

import { DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD } from "../../env";
import { seedUserRoleBinding } from "../../modules/authz/bindings";
import { prepareUserInsert } from "../../modules/sessions/credentials";

export interface SeedSuperAdminOptions {
  username?: string;
  email?: string;
  password?: string;
  name?: string;
}

export interface SeedSystemOptions {
  db: Database;
  superAdmin?: SeedSuperAdminOptions;
  includeDemoModules?: boolean;
}

export interface SeedSystemResult extends SeedRbacCoreResult {
  superAdminUserId: string;
  superAdminUsername: string;
  createdSuperAdmin: boolean;
}

/**
 * Idempotently seeds root Department, code-owned Permissions, built-in `super_admin` Role,
 * Copilot and the initial Super Admin User. Repeated runs preserve operator changes
 * to Copilot and custom role/permission bindings.
 */
export async function seedSystem(options: SeedSystemOptions): Promise<SeedSystemResult> {
  const core = await seedRbacCore(options.db, {
    includeDemoModules: options.includeDemoModules,
  });

  await options.db.transaction(async (tx) => {
    const [copilot] = await tx
      .insert(schema.agentDefinitions)
      .values({
        slug: "copilot",
        name: "Copilot",
        status: "active",
        isBuiltin: true,
      })
      .onConflictDoNothing({ target: schema.agentDefinitions.slug })
      .returning();
    // Re-seeding must leave published edits and a pending draft untouched.
    if (!copilot) return;
    const [version] = await tx
      .insert(schema.agentDefinitionVersions)
      .values({
        definitionId: copilot.id,
        versionNumber: 1,
        bindingSnapshots: { skills: {}, mcpServers: {}, knowledgeBases: {}, models: {} },
        departmentAuditSkill: true,
        tools: [
          "countMyConversations",
          "openUsers",
          "requestUserStatus",
          "updateUserStatus",
          "listScheduledJobs",
          "listFailedJobLogs",
          "listNotices",
          "getNoticeDetail",
          "triggerScheduledJobRun",
          "createNoticeDraft",
          "listMyAutomations",
          "createMyAutomation",
          "updateMyAutomationStatus",
          "updateNoticeDraft",
          "countBannedUsers",
          "exportBannedUsers",
          "getDepartmentTree",
          "listRoles",
          "getRole",
          "compareRoles",
          "searchAuditLogs",
          "searchLoginLogs",
          "getSystemSettings",
          "listAttachments",
          "readAttachment",
          "reviewDepartmentAudit",
        ],
      })
      .returning();
    await tx
      .update(schema.agentDefinitions)
      .set({ publishedVersionId: version!.id })
      .where(eq(schema.agentDefinitions.id, copilot.id));
  });

  await options.db
    .insert(schema.sysExportBizTypes)
    .values(EXPORT_BIZ_TYPE_VALUES.map((code) => ({ code })))
    .onConflictDoNothing({ target: schema.sysExportBizTypes.code });

  const username = (options.superAdmin?.username ?? "admin").trim().toLowerCase();
  const email = (options.superAdmin?.email ?? "admin@example.com").trim().toLowerCase();
  const password = options.superAdmin?.password ?? DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD;
  const name = (options.superAdmin?.name ?? "超级管理员").trim();

  const { superAdminUserId, createdSuperAdmin } = await options.db.transaction(async (tx) => {
    const users = schema.sysUsers;
    const identity = and(
      isNull(users.deletedAt),
      or(sql`lower(${users.username}) = ${username}`, sql`lower(${users.email}) = ${email}`),
    );
    const findExisting = () =>
      tx
        .select({ id: users.id, deptId: users.deptId })
        .from(users)
        .where(identity)
        .limit(1)
        .for("update");

    let [user] = await findExisting();
    let createdSuperAdmin = false;
    if (!user) {
      [user] = await tx
        .insert(users)
        .values(
          await prepareUserInsert({
            id: randomUUID(),
            email,
            password,
            name,
            username,
            deptId: core.rootDepartment.id,
          }),
        )
        .onConflictDoNothing()
        .returning({ id: users.id, deptId: users.deptId });
      createdSuperAdmin = Boolean(user);
      // Two Seed processes may both observe an empty table before the unique insert.
      if (!user) [user] = await findExisting();
    }

    if (!user) throw new Error("Unable to seed the initial Super Admin User");
    if (user.deptId === null) {
      await tx.update(users).set({ deptId: core.rootDepartment.id }).where(eq(users.id, user.id));
    }

    await seedUserRoleBinding(tx, { userId: user.id, roleId: core.superAdminRole.id });
    return { superAdminUserId: user.id, createdSuperAdmin };
  });

  return {
    ...core,
    superAdminUserId,
    superAdminUsername: username,
    createdSuperAdmin,
  };
}
