import { auditLogsExportModule } from "./audit-logs";
import { loginLogsExportModule } from "./login-logs";
import { usersExportModule } from "./users";

export { AUDIT_LOG_EXPORT_COLUMNS } from "./audit-logs";
export { LOGIN_LOG_EXPORT_COLUMNS } from "./login-logs";
export { USER_EXPORT_COLUMNS } from "./users";
export { defineExportModule, type ExportColumnMapping } from "./registry";
export * from "./jobs";

export const CORE_EXPORT_MODULES = [
  usersExportModule,
  auditLogsExportModule,
  loginLogsExportModule,
] as const;

type Modules = typeof CORE_EXPORT_MODULES;
export type ExportBizType = Modules[number]["bizType"];
type BizTypeValues<T extends readonly { readonly bizType: string }[]> = {
  readonly [K in keyof T]: T[K]["bizType"];
};

export const EXPORT_BIZ_TYPE_VALUES = CORE_EXPORT_MODULES.map(
  ({ bizType }) => bizType,
) as unknown as BizTypeValues<Modules>;
export const EXPORT_BIZ_TYPES = Object.fromEntries(
  EXPORT_BIZ_TYPE_VALUES.map((bizType) => [bizType.toUpperCase(), bizType]),
) as { readonly [Type in ExportBizType as Uppercase<Type>]: Type };
