import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import { DICT_CODES, EXPORT_BIZ_TYPES, PERMISSIONS } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";

import { createApiTranslator } from "../../lib/i18n";
import { buildTimestampedExcelFileName, type ExcelColumnDef } from "../excel";
import { type AnyExportDefinition, defineExportDefinition } from "../exports/registry";
import { createUserQueryRepo } from "./query";
import { userExportQuerySchema, type UserItemDto } from "./schema";

const USER_EXPORT_DICT_CODES = [DICT_CODES.USER_STATUS] as const;

/**
 * Declarative ExcelJS column mapping for User exports (shared between synchronous streaming
 * exports and asynchronous BullMQ Export Jobs). Phones are always exported in masked form.
 */
function createUserExportPresentation({ locale, timezone }: RegionalPreferences) {
  const t = createApiTranslator(locale);
  const sheetName = t("excel.usersSheet");
  const columns: readonly ExcelColumnDef<UserItemDto>[] = [
    {
      key: "username",
      header: t("excel.username"),
      width: 18,
      value: (row) => row.username ?? "",
    },
    {
      key: "name",
      header: t("excel.name"),
      width: 16,
      value: (row) => row.name,
    },
    {
      key: "email",
      header: t("excel.email"),
      width: 28,
      value: (row) => row.email,
    },
    {
      key: "phoneMasked",
      header: t("excel.phone"),
      width: 16,
      value: (row) => row.phoneMasked ?? "",
    },
    {
      key: "deptName",
      header: t("excel.dept"),
      width: 20,
      value: (row) => row.deptName ?? "",
    },
    {
      key: "roleNames",
      header: t("excel.roleNames"),
      width: 24,
      value: (row) => row.roleNames.join(locale === "en-US" ? ", " : "、"),
    },
    {
      key: "status",
      header: t("excel.status"),
      width: 12,
      align: "center",
      dictCode: DICT_CODES.USER_STATUS,
      value: (row) => (row.banned ? "disabled" : "active"),
    },
    {
      key: "createdAt",
      header: t("excel.createdAt"),
      width: 22,
      align: "center",
      value: (row) => new Date(row.createdAt),
    },
  ];
  return {
    sheetName,
    columns,
    buildFileName: (now?: Date) => buildTimestampedExcelFileName(sheetName, timezone, now),
  };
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
    dictCodes: USER_EXPORT_DICT_CODES,
    presentation: createUserExportPresentation,
    countRows: (filters, actor) => userQuery.countForExport(filters, actor),
    iterateBatches: (filters, actor, options) =>
      userQuery.iterateExportBatches(filters, actor, options),
    summarizeFiltersForAudit: (filters) => ({
      keyword: filters.keyword ?? null,
      hasPhoneFilter: Boolean(filters.phone),
      deptId: filters.deptId ?? null,
      status: filters.status ?? null,
      startAt: filters.startAt ?? null,
      endAt: filters.endAt ?? null,
      endBefore: filters.endBefore ?? null,
      sortBy: filters.sortBy,
      sortOrder: filters.sortOrder,
    }),
  });
}
