import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import { DICT_CODES, EXPORT_BIZ_TYPES, PERMISSIONS } from "@workspace/shared";

import { buildTimestampedExcelFileName, type ExcelColumnDef, formatExportDateTime } from "../excel";
import { type AnyExportDefinition, defineExportDefinition } from "../exports/registry";
import { createUserQueryRepo } from "./query";
import { userExportQuerySchema, type UserItemDto } from "./schema";

export const USER_EXPORT_SHEET_NAME = "用户列表" as const;

export const USER_EXPORT_DICT_CODES = [DICT_CODES.USER_STATUS] as const;

/**
 * Declarative ExcelJS column mapping for User exports (shared between synchronous streaming
 * exports and asynchronous BullMQ Export Jobs). Phones are always exported in masked form.
 */
export const USER_EXPORT_COLUMNS: readonly ExcelColumnDef<UserItemDto>[] = [
  {
    key: "username",
    header: "用户名",
    width: 18,
    value: (row) => row.username ?? "",
  },
  {
    key: "name",
    header: "姓名",
    width: 16,
    value: (row) => row.name,
  },
  {
    key: "email",
    header: "邮箱",
    width: 28,
    value: (row) => row.email,
  },
  {
    key: "phoneMasked",
    header: "手机号",
    width: 16,
    value: (row) => row.phoneMasked ?? "",
  },
  {
    key: "deptName",
    header: "所属部门",
    width: 20,
    value: (row) => row.deptName ?? "",
  },
  {
    key: "roleNames",
    header: "角色",
    width: 24,
    value: (row) => row.roleNames.join("、"),
  },
  {
    key: "status",
    header: "状态",
    width: 12,
    align: "center",
    dictCode: DICT_CODES.USER_STATUS,
    value: (row) => (row.banned ? "disabled" : "active"),
  },
  {
    key: "createdAt",
    header: "创建时间",
    width: 22,
    align: "center",
    value: (row) => formatExportDateTime(row.createdAt),
  },
];

export function buildUserExportFileName(now: Date = new Date()): string {
  return buildTimestampedExcelFileName(USER_EXPORT_SHEET_NAME, now);
}

/**
 * Registers User export into the generic `ExportDefinitionRegistry` backed strictly by the
 * read-only `UserQueryRepo` (zero dependency on `SessionGovernanceService` or mutation services).
 */
export function createUserExportDefinition(deps: {
  readonly db: Database;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
}): AnyExportDefinition {
  const userQuery = createUserQueryRepo(deps.db, deps.fieldCryptoKeyRing);

  return defineExportDefinition({
    bizType: EXPORT_BIZ_TYPES.USERS,
    permission: PERMISSIONS.SYSTEM_USER_EXPORT,
    filterSchema: userExportQuerySchema,
    sheetName: USER_EXPORT_SHEET_NAME,
    dictCodes: USER_EXPORT_DICT_CODES,
    columns: USER_EXPORT_COLUMNS,
    buildFileName: buildUserExportFileName,
    countRows: (filters, actor) => userQuery.countForExport(filters, actor),
    iterateBatches: (filters, actor, options) =>
      userQuery.iterateExportBatches(filters, actor, options),
    summarizeFiltersForAudit: (filters) => ({
      keyword: filters.keyword ?? null,
      hasPhoneFilter: Boolean(filters.phone),
      deptId: filters.deptId ?? null,
      status: filters.status ?? null,
      sortBy: filters.sortBy,
      sortOrder: filters.sortOrder,
    }),
  });
}
