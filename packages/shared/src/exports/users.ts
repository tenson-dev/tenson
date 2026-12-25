import { defineExportModule, type ExportColumnMapping } from "./registry";

export const USER_EXPORT_COLUMNS = {
  username: ["username", "email"],
  name: ["name"],
  phoneMasked: ["phoneMasked"],
  deptName: ["deptName"],
  roles: ["roleNames"],
  status: ["status"],
  createdAt: ["createdAt"],
} as const satisfies ExportColumnMapping;

export const usersExportModule = defineExportModule({
  bizType: "users",
  columns: USER_EXPORT_COLUMNS,
});
