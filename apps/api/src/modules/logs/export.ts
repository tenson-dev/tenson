import type { Database } from "@workspace/db";
import {
  AUDIT_LOG_EXPORT_COLUMNS,
  EXPORT_BIZ_TYPES,
  LOGIN_LOG_EXPORT_COLUMNS,
  PERMISSIONS,
} from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";

import { createApiTranslator } from "../../lib/i18n";
import { buildTimestampedExcelFileName, type ExcelColumnDef } from "../excel";
import { type AnyExportDefinition, defineExportDefinition } from "../exports/registry";
import { defineExportRequest } from "../exports/schema";
import {
  auditLogExportQuerySchema,
  auditLogIdParamSchema,
  type AuditLogItemDto,
  loginLogExportQuerySchema,
  loginLogIdParamSchema,
  type LoginLogItemDto,
} from "./schema";
import { createLogsService } from "./service";

export const auditLogExportEndpoint = {
  path: "/api/logs/audit/export",
  tag: "Logs",
  bizType: EXPORT_BIZ_TYPES.AUDIT_LOGS,
  permission: PERMISSIONS.LOG_AUDIT_EXPORT,
  ...defineExportRequest(
    auditLogExportQuerySchema,
    auditLogIdParamSchema.shape.id,
    AUDIT_LOG_EXPORT_COLUMNS,
  ),
} as const;

export const loginLogExportEndpoint = {
  path: "/api/logs/login/export",
  tag: "Logs",
  bizType: EXPORT_BIZ_TYPES.LOGIN_LOGS,
  permission: PERMISSIONS.LOG_LOGIN_EXPORT,
  ...defineExportRequest(
    loginLogExportQuerySchema,
    loginLogIdParamSchema.shape.id,
    LOGIN_LOG_EXPORT_COLUMNS,
  ),
} as const;

function createAuditLogExportPresentation({ locale, timezone }: RegionalPreferences) {
  const t = createApiTranslator(locale);
  const sheetName = t("excel.auditLogsSheet");
  const columns: readonly ExcelColumnDef<AuditLogItemDto>[] = [
    {
      key: "createdAt",
      header: t("excel.createdAt"),
      width: 22,
      align: "center",
      value: (row) => new Date(row.createdAt),
    },
    {
      key: "actorName",
      header: t("excel.actorName"),
      width: 16,
      value: (row) => row.userName ?? "",
    },
    {
      key: "actorUsername",
      header: t("excel.actorUsername"),
      width: 18,
      value: (row) => row.username ?? "",
    },
    {
      key: "actorType",
      header: t("excel.actorType"),
      width: 16,
      value: (row) => t(row.actorType === "agent" ? "excel.actorAgent" : "excel.actorUser"),
    },
    {
      key: "interruptId",
      header: t("excel.interruptId"),
      width: 40,
      value: (row) => row.interruptId ?? "",
    },
    {
      key: "action",
      header: t("excel.action"),
      width: 28,
      value: (row) => row.action,
    },
    {
      key: "method",
      header: t("excel.method"),
      width: 10,
      align: "center",
      value: (row) => row.method,
    },
    {
      key: "path",
      header: t("excel.path"),
      width: 34,
      value: (row) => row.path,
    },
    {
      key: "statusCode",
      header: t("excel.statusCode"),
      width: 12,
      align: "center",
      value: (row) => row.statusCode,
    },
    {
      key: "durationMs",
      header: t("excel.durationMs"),
      width: 12,
      align: "right",
      value: (row) => row.durationMs,
    },
    {
      key: "ip",
      header: t("excel.ip"),
      width: 18,
      value: (row) => row.ip ?? "",
    },
    {
      key: "impersonatedByName",
      header: t("excel.impersonatedByName"),
      width: 18,
      value: (row) => row.impersonatedByName ?? row.impersonatedByUsername ?? "",
    },
  ];
  return {
    sheetName,
    columns,
    buildFileName: (now?: Date) => buildTimestampedExcelFileName(sheetName, timezone, now),
  };
}

function createLoginLogExportPresentation({ locale, timezone }: RegionalPreferences) {
  const t = createApiTranslator(locale);
  const sheetName = t("excel.loginLogsSheet");
  const columns: readonly ExcelColumnDef<LoginLogItemDto>[] = [
    {
      key: "createdAt",
      header: t("excel.createdAt"),
      width: 22,
      align: "center",
      value: (row) => new Date(row.createdAt),
    },
    {
      key: "username",
      header: t("excel.username"),
      width: 18,
      value: (row) => row.username,
    },
    {
      key: "status",
      header: t("excel.status"),
      width: 12,
      align: "center",
      value: (row) =>
        row.status === "failure" ? t("excel.loginFailure") : t("excel.loginSuccess"),
    },
    {
      key: "failReason",
      header: t("excel.failReason"),
      width: 24,
      value: (row) => row.failReason ?? "",
    },
    {
      key: "ip",
      header: t("excel.ip"),
      width: 18,
      value: (row) => row.ip ?? "",
    },
    {
      key: "userAgent",
      header: t("excel.userAgent"),
      width: 40,
      value: (row) => row.userAgent ?? "",
    },
  ];
  return {
    sheetName,
    columns,
    buildFileName: (now?: Date) => buildTimestampedExcelFileName(sheetName, timezone, now),
  };
}

export function createAuditLogExportDefinition(deps: {
  readonly db: Database;
}): AnyExportDefinition {
  const logs = createLogsService(deps.db);
  return defineExportDefinition({
    ...auditLogExportEndpoint,
    dictCodes: [],
    presentation: createAuditLogExportPresentation,
    countRows: (filters, _actor, selectedIds) => logs.countAuditLogsForExport(filters, selectedIds),
    iterateBatches: (filters, _actor, options) =>
      logs.iterateAuditLogExportBatches(filters, options),
  });
}

export function createLoginLogExportDefinition(deps: {
  readonly db: Database;
}): AnyExportDefinition {
  const logs = createLogsService(deps.db);
  return defineExportDefinition({
    ...loginLogExportEndpoint,
    dictCodes: [],
    presentation: createLoginLogExportPresentation,
    countRows: (filters, _actor, selectedIds) => logs.countLoginLogsForExport(filters, selectedIds),
    iterateBatches: (filters, _actor, options) =>
      logs.iterateLoginLogExportBatches(filters, options),
  });
}
