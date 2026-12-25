import { defineExportModule, type ExportColumnMapping } from "./registry";

export const AUDIT_LOG_EXPORT_COLUMNS = {
  createdAt: ["createdAt"],
  actor: ["actorName", "actorUsername", "impersonatedByName"],
  actorType: ["actorType"],
  interruptId: ["interruptId"],
  action: ["action"],
  request: ["method", "path"],
  statusCode: ["statusCode"],
  durationMs: ["durationMs"],
  ip: ["ip"],
} as const satisfies ExportColumnMapping;

export const auditLogsExportModule = defineExportModule({
  bizType: "audit_logs",
  columns: AUDIT_LOG_EXPORT_COLUMNS,
});
