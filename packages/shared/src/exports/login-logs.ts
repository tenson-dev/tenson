import { defineExportModule, type ExportColumnMapping } from "./registry";

export const LOGIN_LOG_EXPORT_COLUMNS = {
  createdAt: ["createdAt"],
  username: ["username"],
  status: ["status"],
  failReason: ["failReason"],
  ip: ["ip"],
  userAgent: ["userAgent"],
} as const satisfies ExportColumnMapping;

export const loginLogsExportModule = defineExportModule({
  bizType: "login_logs",
  columns: LOGIN_LOG_EXPORT_COLUMNS,
});
