import {
  BUILTIN_AGENT_HISTORY_CLEANUP_JOB,
  BUILTIN_APPROVAL_CLEANUP_JOB,
  BUILTIN_AUTH_RECORDS_CLEANUP_JOB,
  BUILTIN_USAGE_ROLLUP_JOB,
  BUILTIN_EXPORT_CLEANUP_JOB,
  BUILTIN_LOG_CLEANUP_JOB,
  DICT_CODES,
  DICT_TAG_VARIANTS,
  type DictTagVariant,
  EXPORT_CLEANUP_BUILTIN_KEY,
  getPermissionCatalog,
  LOG_CLEANUP_BUILTIN_KEY,
  type PermissionCatalogEntry,
  SCHEDULED_JOB_STATUSES,
  SUPER_ADMIN_ROLE_CODE,
} from "@tenson/shared";
import { ENTITY_TRANSLATION_LOCALES, type EntityTranslationLocale } from "@tenson/shared/i18n";
import zhCNMessages from "@tenson/shared/i18n/messages/zh-CN";
import { and, asc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";

import type { Database } from "./client";
import { DEPT_TREE_ADVISORY_LOCK_KEY } from "./data-scope";
import { sysDepartments, type DepartmentRow } from "./schema/departments";
import { sysDictData, sysDictTypes } from "./schema/dictionaries";
import { sysJobs } from "./schema/jobs";
import { sysPermissions, sysRoles, type RoleRow } from "./schema/rbac";
import { sysTranslations } from "./schema/translations";

export interface SeedRbacCoreOptions {
  /** Optional catalog override for testing unordered declarations or deprecated Permission cleanup. */
  readonly permissionCatalog?: readonly PermissionCatalogEntry[];
  /** Include optional demo/example Permissions (e.g. `example:attachment:*`). Defaults to `false`. */
  readonly includeDemoModules?: boolean;
}

export interface SeedRbacCoreResult {
  rootDepartment: DepartmentRow;
  superAdminRole: RoleRow;
  syncedPermissionCount: number;
  removedPermissionCount: number;
  seededDictionaryCount: number;
  seededJobCount: number;
}

type SeedTranslations = Record<EntityTranslationLocale, string>;

function toSeedTranslations(
  entityType: "dict_type" | "dict_item",
  id: number,
  field: "name" | "label",
  translations: SeedTranslations,
): (typeof sysTranslations.$inferInsert)[] {
  return ENTITY_TRANSLATION_LOCALES.map((locale) => ({
    entityType,
    entityId: String(id),
    locale,
    translations: { [field]: translations[locale] },
  }));
}

interface DefaultDictionarySeed {
  code: string;
  name: string;
  translations: SeedTranslations;
  remark: string;
  items: ReadonlyArray<{
    label: string;
    translations: SeedTranslations;
    value: string;
    tagVariant: DictTagVariant;
    sortOrder: number;
    isDefault?: boolean;
  }>;
}

const DEFAULT_DICTIONARIES: readonly DefaultDictionarySeed[] = [
  {
    code: DICT_CODES.COMMON_STATUS,
    name: "通用状态",
    translations: { "en-US": "General status", "ja-JP": "共通ステータス" },
    remark: "用于部门、角色、字典等资源的通用启停状态",
    items: [
      {
        label: "启用",
        translations: { "en-US": "Enabled", "ja-JP": "有効" },
        value: "active",
        tagVariant: DICT_TAG_VARIANTS.SUCCESS,
        sortOrder: 10,
        isDefault: true,
      },
      {
        label: "停用",
        translations: { "en-US": "Disabled", "ja-JP": "無効" },
        value: "disabled",
        tagVariant: DICT_TAG_VARIANTS.WARNING,
        sortOrder: 20,
      },
    ],
  },
  {
    code: DICT_CODES.USER_STATUS,
    name: "用户状态",
    translations: { "en-US": "User status", "ja-JP": "ユーザーステータス" },
    remark: "用于后台用户启用与封禁停用状态展示",
    items: [
      {
        label: "正常",
        translations: { "en-US": "Active", "ja-JP": "有効" },
        value: "active",
        tagVariant: DICT_TAG_VARIANTS.SUCCESS,
        sortOrder: 10,
        isDefault: true,
      },
      {
        label: "停用",
        translations: { "en-US": "Disabled", "ja-JP": "無効" },
        value: "disabled",
        tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
        sortOrder: 20,
      },
    ],
  },
  {
    code: DICT_CODES.NOTICE_TYPE,
    name: "公告类型",
    translations: { "en-US": "Notice type", "ja-JP": "お知らせの種類" },
    remark: "区分日常工作通知与正式系统公告",
    items: [
      {
        label: "通知",
        translations: { "en-US": "Notification", "ja-JP": "通知" },
        value: "notice",
        tagVariant: DICT_TAG_VARIANTS.INFO,
        sortOrder: 10,
        isDefault: true,
      },
      {
        label: "公告",
        translations: { "en-US": "Announcement", "ja-JP": "お知らせ" },
        value: "announcement",
        tagVariant: DICT_TAG_VARIANTS.WARNING,
        sortOrder: 20,
      },
    ],
  },
  {
    code: DICT_CODES.JOB_STATUS,
    name: "任务状态",
    translations: { "en-US": "Job status", "ja-JP": "ジョブステータス" },
    remark: "用于定时任务与异步导出任务的执行状态",
    items: [
      {
        label: "等待中",
        translations: { "en-US": "Pending", "ja-JP": "待機中" },
        value: "pending",
        tagVariant: DICT_TAG_VARIANTS.SECONDARY,
        sortOrder: 10,
      },
      {
        label: "执行中",
        translations: { "en-US": "Running", "ja-JP": "実行中" },
        value: "running",
        tagVariant: DICT_TAG_VARIANTS.INFO,
        sortOrder: 20,
      },
      {
        label: "成功",
        translations: { "en-US": "Succeeded", "ja-JP": "成功" },
        value: "success",
        tagVariant: DICT_TAG_VARIANTS.SUCCESS,
        sortOrder: 30,
      },
      {
        label: "失败",
        translations: { "en-US": "Failed", "ja-JP": "失敗" },
        value: "failed",
        tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
        sortOrder: 40,
      },
    ],
  },
  {
    code: DICT_CODES.LOGIN_STATUS,
    name: "登录结果",
    translations: { "en-US": "Sign-in result", "ja-JP": "ログイン結果" },
    remark: "用于登录日志成功与失败结果标识",
    items: [
      {
        label: "成功",
        translations: { "en-US": "Succeeded", "ja-JP": "成功" },
        value: "success",
        tagVariant: DICT_TAG_VARIANTS.SUCCESS,
        sortOrder: 10,
      },
      {
        label: "失败",
        translations: { "en-US": "Failed", "ja-JP": "失敗" },
        value: "failure",
        tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
        sortOrder: 20,
      },
    ],
  },
];

const DEFAULT_SCHEDULED_JOBS = [
  {
    ...BUILTIN_EXPORT_CLEANUP_JOB,
    cronExpression: "0 3 * * *",
    payload: { dryRun: false },
    status: SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: 3,
    timeoutMs: 300_000,
    remark:
      "每日凌晨 03:00（UTC）自动清理已过期的异步导出产物、导入错误报告及超期未确认上传文件（保留天数默认读取系统设置 sys.export.retentionDays）",
  },
  {
    ...BUILTIN_LOG_CLEANUP_JOB,
    builtinKey: LOG_CLEANUP_BUILTIN_KEY,
    cronExpression: "0 4 * * *",
    payload: { dryRun: false },
    status: SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: 3,
    timeoutMs: 300_000,
    remark: "每日 04:00（UTC）按系统设置清理过期的操作审计日志、登录日志和终态任务日志",
  },
  {
    ...BUILTIN_USAGE_ROLLUP_JOB,
    builtinKey: BUILTIN_USAGE_ROLLUP_JOB.handlerKey,
    cronExpression: "*/5 * * * *",
    payload: {},
    status: SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: 3,
    timeoutMs: 300_000,
    remark: "每 5 分钟按 UTC 自然日汇总新增用量",
  },
  {
    ...BUILTIN_APPROVAL_CLEANUP_JOB,
    builtinKey: BUILTIN_APPROVAL_CLEANUP_JOB.handlerKey,
    cronExpression: "*/5 * * * *",
    payload: {},
    status: SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: 3,
    timeoutMs: 300_000,
    remark: "每 5 分钟取消过期审批并终止挂起的智能体运行",
  },
  {
    ...BUILTIN_AUTH_RECORDS_CLEANUP_JOB,
    builtinKey: BUILTIN_AUTH_RECORDS_CLEANUP_JOB.handlerKey,
    cronExpression: "0 2 * * *",
    payload: { dryRun: false },
    status: SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: 3,
    timeoutMs: 300_000,
    remark: "每日 02:00（UTC）分批清理过期的会话和密码重置令牌",
  },
  {
    ...BUILTIN_AGENT_HISTORY_CLEANUP_JOB,
    builtinKey: BUILTIN_AGENT_HISTORY_CLEANUP_JOB.handlerKey,
    cronExpression: "0 5 * * *",
    payload: { dryRun: false },
    status: SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: 3,
    timeoutMs: 300_000,
    remark: "每日 05:00（UTC）按系统设置分批清理过期的智能体运行、评估和已归档对话",
  },
] as const;

/**
 * Idempotently initializes the root Department, code-owned Permission catalog, built-in
 * `super_admin` Role, base Dictionaries/Dictionary Items, and built-in System Configs
 * without duplicating records or overwriting operator-modified settings.
 */
export async function seedRbacCore(
  db: Database,
  options: SeedRbacCoreOptions = {},
): Promise<SeedRbacCoreResult> {
  const permissionCatalog =
    options.permissionCatalog ??
    getPermissionCatalog({ includeDemoModules: options.includeDemoModules ?? false });

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${DEPT_TREE_ADVISORY_LOCK_KEY})`);

    // 1. Ensure root Department exists
    const existingRoots = await tx
      .select()
      .from(sysDepartments)
      .where(isNull(sysDepartments.parentId))
      .limit(1);

    let rootDepartment = existingRoots[0];
    if (!rootDepartment) {
      const [inserted] = await tx
        .insert(sysDepartments)
        .values({
          parentId: null,
          name: "总公司",
          path: "0",
          sortOrder: 0,
          status: "active",
        })
        .returning();

      if (!inserted) {
        throw new Error("Failed to insert root Department");
      }

      const [updated] = await tx
        .update(sysDepartments)
        .set({ path: String(inserted.id) })
        .where(eq(sysDepartments.id, inserted.id))
        .returning();

      if (!updated) {
        throw new Error("Failed to set ltree path on root Department");
      }
      rootDepartment = updated;
    }

    // 2. Sync code-owned Permission catalog (strict parent-before-child order) into sys_permissions
    const codeToId = new Map<string, number>();
    for (const entry of permissionCatalog) {
      let parentId: number | null = null;
      if (entry.parentCode) {
        const resolvedParentId = codeToId.get(entry.parentCode);
        if (resolvedParentId === undefined) {
          throw new Error(
            `Permission "${entry.code}" declares parentCode "${entry.parentCode}" before its parent is declared in the permission catalog`,
          );
        }
        parentId = resolvedParentId;
      }
      const permissionName =
        entry.name ??
        zhCNMessages.permissions[entry.code as keyof typeof zhCNMessages.permissions] ??
        entry.code;
      const [upserted] = await tx
        .insert(sysPermissions)
        .values({
          parentId,
          code: entry.code,
          name: permissionName,
          type: entry.type,
          routeKey: entry.routeKey,
          icon: entry.icon,
          sortOrder: entry.sortOrder,
        })
        .onConflictDoUpdate({
          target: sysPermissions.code,
          set: {
            parentId,
            name: permissionName,
            type: entry.type,
            routeKey: entry.routeKey,
            icon: entry.icon,
            sortOrder: entry.sortOrder,
          },
        })
        .returning({ id: sysPermissions.id });

      if (!upserted) {
        throw new Error(`Failed to upsert permission ${entry.code}`);
      }
      codeToId.set(entry.code, upserted.id);
    }

    // Remove deprecated Permissions that are no longer declared in the code-owned catalog.
    // `sys_role_permissions` cascades on Permission delete; clear self-referencing parent links first
    // so multi-level deprecated subtrees delete safely regardless of row order.
    const activePermissionCodes = Array.from(codeToId.keys());
    const deprecatedPermissions =
      activePermissionCodes.length > 0
        ? await tx
            .select({ id: sysPermissions.id })
            .from(sysPermissions)
            .where(notInArray(sysPermissions.code, activePermissionCodes))
        : await tx.select({ id: sysPermissions.id }).from(sysPermissions);

    if (deprecatedPermissions.length > 0) {
      const deprecatedIds = deprecatedPermissions.map((row) => row.id);
      await tx
        .update(sysPermissions)
        .set({ parentId: null })
        .where(inArray(sysPermissions.id, deprecatedIds));
      await tx.delete(sysPermissions).where(inArray(sysPermissions.id, deprecatedIds));
    }

    // 3. Ensure built-in `super_admin` Role exists
    await tx
      .insert(sysRoles)
      .values({
        code: SUPER_ADMIN_ROLE_CODE,
        name: "超级管理员",
        dataScope: "ALL",
        status: "active",
      })
      .onConflictDoNothing({ target: sysRoles.code });

    const [superAdminRole] = await tx
      .select()
      .from(sysRoles)
      .where(eq(sysRoles.code, SUPER_ADMIN_ROLE_CODE))
      .limit(1);

    if (!superAdminRole) {
      throw new Error("Failed to ensure built-in super_admin Role");
    }

    // 4. Ensure base Dictionaries & Dictionary Items exist (only seed default items when the
    //    Dictionary is newly created so operator edits, deletions, and default switches persist)
    for (const dict of DEFAULT_DICTIONARIES) {
      const [createdDictType] = await tx
        .insert(sysDictTypes)
        .values({
          code: dict.code,
          name: dict.name,
          status: "active",
          remark: dict.remark,
        })
        .onConflictDoNothing({ target: sysDictTypes.code })
        .returning({ id: sysDictTypes.id });

      if (createdDictType && dict.items.length > 0) {
        await tx
          .insert(sysDictData)
          .values(
            dict.items.map((item) => ({
              dictTypeId: createdDictType.id,
              label: item.label,
              value: item.value,
              tagVariant: item.tagVariant,
              sortOrder: item.sortOrder,
              isDefault: Boolean(item.isDefault),
              status: "active" as const,
            })),
          )
          .onConflictDoNothing({
            target: [sysDictData.dictTypeId, sysDictData.value],
          });
      }

      // Existing Dictionary writes lock this row before editing or removing its Dictionary Items.
      const [dictType] = await tx
        .select({ id: sysDictTypes.id })
        .from(sysDictTypes)
        .where(eq(sysDictTypes.code, dict.code))
        .for("update");
      if (!dictType) continue;

      const existingItems = await tx
        .select({ id: sysDictData.id, value: sysDictData.value })
        .from(sysDictData)
        .where(eq(sysDictData.dictTypeId, dictType.id));
      const seedItems = new Map(dict.items.map((item) => [item.value, item.translations]));
      const translations = toSeedTranslations("dict_type", dictType.id, "name", dict.translations);
      for (const item of existingItems) {
        const labels = seedItems.get(item.value);
        if (labels) translations.push(...toSeedTranslations("dict_item", item.id, "label", labels));
      }

      await tx
        .insert(sysTranslations)
        .values(translations)
        .onConflictDoNothing({
          target: [sysTranslations.entityType, sysTranslations.entityId, sysTranslations.locale],
        });
    }

    // 5. Backfill missing builtinKey on legacy export cleanup jobs before seeding defaults so
    //    operator-renamed or regrouped built-in jobs stay idempotent instead of being duplicated on re-seed.
    const [existingExportBuiltin] = await tx
      .select({ id: sysJobs.id })
      .from(sysJobs)
      .where(eq(sysJobs.builtinKey, EXPORT_CLEANUP_BUILTIN_KEY))
      .limit(1);
    if (!existingExportBuiltin) {
      const [legacyExportJob] = await tx
        .select({ id: sysJobs.id })
        .from(sysJobs)
        .where(and(isNull(sysJobs.builtinKey), eq(sysJobs.handlerKey, EXPORT_CLEANUP_BUILTIN_KEY)))
        .orderBy(asc(sysJobs.id))
        .limit(1);
      if (legacyExportJob) {
        await tx
          .update(sysJobs)
          .set({ builtinKey: EXPORT_CLEANUP_BUILTIN_KEY })
          .where(eq(sysJobs.id, legacyExportJob.id));
      }
    }

    // Ensure built-in Scheduled Jobs exist (preserve operator cron/status/name edits via onConflictDoNothing)
    await tx
      .insert(sysJobs)
      .values(
        DEFAULT_SCHEDULED_JOBS.map((job) => ({
          name: job.name,
          jobGroup: job.jobGroup,
          handlerKey: job.handlerKey,
          builtinKey: job.builtinKey,
          cronExpression: job.cronExpression,
          payload: job.payload,
          status: job.status,
          retryAttempts: job.retryAttempts,
          timeoutMs: job.timeoutMs,
          remark: job.remark,
        })),
      )
      .onConflictDoNothing();

    return {
      rootDepartment,
      superAdminRole,
      syncedPermissionCount: codeToId.size,
      removedPermissionCount: deprecatedPermissions.length,
      seededDictionaryCount: DEFAULT_DICTIONARIES.length,
      seededJobCount: DEFAULT_SCHEDULED_JOBS.length,
    };
  });
}
