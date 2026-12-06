import {
  DICT_CODES,
  DICT_TAG_VARIANTS,
  type DictTagVariant,
  PERMISSION_CATALOG,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import { eq, isNull, sql } from "drizzle-orm";

import type { Database } from "./client";
import { DEPT_TREE_ADVISORY_LOCK_KEY } from "./data-scope";
import { sysConfigs } from "./schema/configs";
import { sysDepartments, type DepartmentRow } from "./schema/departments";
import { sysDictData, sysDictTypes } from "./schema/dictionaries";
import { sysPermissions, sysRoles, type RoleRow } from "./schema/rbac";

export interface SeedRbacCoreResult {
  rootDepartment: DepartmentRow;
  superAdminRole: RoleRow;
  syncedPermissionCount: number;
  seededDictionaryCount: number;
  seededConfigCount: number;
}

interface DefaultDictionarySeed {
  code: string;
  name: string;
  remark: string;
  items: ReadonlyArray<{
    label: string;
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
    remark: "用于部门、角色、字典等资源的通用启停状态",
    items: [
      {
        label: "启用",
        value: "active",
        tagVariant: DICT_TAG_VARIANTS.SUCCESS,
        sortOrder: 10,
        isDefault: true,
      },
      { label: "停用", value: "disabled", tagVariant: DICT_TAG_VARIANTS.WARNING, sortOrder: 20 },
    ],
  },
  {
    code: DICT_CODES.USER_STATUS,
    name: "用户状态",
    remark: "用于后台用户启用与封禁停用状态展示",
    items: [
      {
        label: "正常",
        value: "active",
        tagVariant: DICT_TAG_VARIANTS.SUCCESS,
        sortOrder: 10,
        isDefault: true,
      },
      {
        label: "停用",
        value: "disabled",
        tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
        sortOrder: 20,
      },
    ],
  },
  {
    code: DICT_CODES.NOTICE_TYPE,
    name: "公告类型",
    remark: "区分日常工作通知与正式系统公告",
    items: [
      {
        label: "通知",
        value: "notice",
        tagVariant: DICT_TAG_VARIANTS.INFO,
        sortOrder: 10,
        isDefault: true,
      },
      {
        label: "公告",
        value: "announcement",
        tagVariant: DICT_TAG_VARIANTS.WARNING,
        sortOrder: 20,
      },
    ],
  },
  {
    code: DICT_CODES.JOB_STATUS,
    name: "任务状态",
    remark: "用于定时任务与异步导出任务的执行状态",
    items: [
      {
        label: "等待中",
        value: "pending",
        tagVariant: DICT_TAG_VARIANTS.SECONDARY,
        sortOrder: 10,
      },
      { label: "执行中", value: "running", tagVariant: DICT_TAG_VARIANTS.INFO, sortOrder: 20 },
      { label: "成功", value: "success", tagVariant: DICT_TAG_VARIANTS.SUCCESS, sortOrder: 30 },
      {
        label: "失败",
        value: "failed",
        tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
        sortOrder: 40,
      },
    ],
  },
  {
    code: DICT_CODES.LOGIN_STATUS,
    name: "登录结果",
    remark: "用于登录日志成功与失败结果标识",
    items: [
      { label: "成功", value: "success", tagVariant: DICT_TAG_VARIANTS.SUCCESS, sortOrder: 10 },
      {
        label: "失败",
        value: "failure",
        tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
        sortOrder: 20,
      },
    ],
  },
];

const DEFAULT_SYSTEM_CONFIGS = [
  {
    configKey: "sys.name",
    name: "系统名称",
    configValue: "TanStack Admin",
    isBuiltin: true,
    remark: "后台管理平台展示名称",
  },
  {
    configKey: "sys.user.initPasswordMinLength",
    name: "用户密码最小长度",
    configValue: "8",
    isBuiltin: true,
    remark: "管理员创建用户或重置密码时的最小密码位数",
  },
  {
    configKey: "sys.export.retentionDays",
    name: "导出文件保留天数",
    configValue: "7",
    isBuiltin: true,
    remark: "异步导出任务产物在对象存储中的默认保留天数",
  },
] as const;

/**
 * Idempotently initializes the root Department, code-owned Permission catalog, built-in
 * `super_admin` Role, base Dictionaries/Dictionary Items, and built-in System Configs
 * without duplicating records or overwriting operator-modified settings.
 */
export async function seedRbacCore(db: Database): Promise<SeedRbacCoreResult> {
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

    // 2. Sync code-owned Permission catalog (parent-before-child) into sys_permissions
    const codeToId = new Map<string, number>();
    for (const entry of PERMISSION_CATALOG) {
      const parentId = entry.parentCode ? (codeToId.get(entry.parentCode) ?? null) : null;
      const [upserted] = await tx
        .insert(sysPermissions)
        .values({
          parentId,
          code: entry.code,
          name: entry.name,
          type: entry.type,
          routeKey: entry.routeKey,
          icon: entry.icon,
          sortOrder: entry.sortOrder,
        })
        .onConflictDoUpdate({
          target: sysPermissions.code,
          set: {
            parentId,
            name: entry.name,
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

    // 4. Ensure base Dictionaries & Dictionary Items exist (preserve admin edits via onConflictDoNothing)
    for (const dict of DEFAULT_DICTIONARIES) {
      await tx
        .insert(sysDictTypes)
        .values({
          code: dict.code,
          name: dict.name,
          status: "active",
          remark: dict.remark,
        })
        .onConflictDoNothing({ target: sysDictTypes.code });

      const [dictType] = await tx
        .select({ id: sysDictTypes.id })
        .from(sysDictTypes)
        .where(eq(sysDictTypes.code, dict.code))
        .limit(1);

      if (!dictType) {
        throw new Error(`Failed to ensure dictionary ${dict.code}`);
      }

      if (dict.items.length > 0) {
        await tx
          .insert(sysDictData)
          .values(
            dict.items.map((item) => ({
              dictTypeId: dictType.id,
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
    }

    // 5. Ensure built-in System Configs exist (preserve admin edits via onConflictDoNothing)
    await tx
      .insert(sysConfigs)
      .values(
        DEFAULT_SYSTEM_CONFIGS.map((cfg) => ({
          configKey: cfg.configKey,
          name: cfg.name,
          configValue: cfg.configValue,
          isBuiltin: cfg.isBuiltin,
          remark: cfg.remark,
        })),
      )
      .onConflictDoNothing({ target: sysConfigs.configKey });

    return {
      rootDepartment,
      superAdminRole,
      syncedPermissionCount: codeToId.size,
      seededDictionaryCount: DEFAULT_DICTIONARIES.length,
      seededConfigCount: DEFAULT_SYSTEM_CONFIGS.length,
    };
  });
}
