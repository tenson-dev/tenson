import { definePermissionModule, PERMISSION_TYPES } from "./registry";
import { systemPermissionModule } from "./system";

const EXAMPLE_PERMISSIONS_MAP = {
  EXAMPLE_ATTACHMENT_READ: "example:attachment:read",
  EXAMPLE_ATTACHMENT_CREATE: "example:attachment:create",
  EXAMPLE_ATTACHMENT_UPDATE: "example:attachment:update",
  EXAMPLE_ATTACHMENT_DELETE: "example:attachment:delete",
} as const;

/**
 * Optional demo/example Permission module for the attachment showcase.
 * Excluded from production Permission catalogs unless demo modules are explicitly enabled.
 */
export const examplePermissionModule = definePermissionModule({
  id: "example",
  optional: true,
  permissions: EXAMPLE_PERMISSIONS_MAP,
  entries: [
    {
      code: EXAMPLE_PERMISSIONS_MAP.EXAMPLE_ATTACHMENT_READ,
      parentCode: systemPermissionModule.permissions.SYSTEM,
      type: PERMISSION_TYPES.ACTION,
      routeKey: null,
      icon: null,
      sortOrder: 100,
    },
    {
      code: EXAMPLE_PERMISSIONS_MAP.EXAMPLE_ATTACHMENT_CREATE,
      parentCode: systemPermissionModule.permissions.SYSTEM,
      type: PERMISSION_TYPES.ACTION,
      routeKey: null,
      icon: null,
      sortOrder: 110,
    },
    {
      code: EXAMPLE_PERMISSIONS_MAP.EXAMPLE_ATTACHMENT_UPDATE,
      parentCode: systemPermissionModule.permissions.SYSTEM,
      type: PERMISSION_TYPES.ACTION,
      routeKey: null,
      icon: null,
      sortOrder: 120,
    },
    {
      code: EXAMPLE_PERMISSIONS_MAP.EXAMPLE_ATTACHMENT_DELETE,
      parentCode: systemPermissionModule.permissions.SYSTEM,
      type: PERMISSION_TYPES.ACTION,
      routeKey: null,
      icon: null,
      sortOrder: 130,
    },
  ],
  auditModules: [{ value: "example:attachment:" }],
});
