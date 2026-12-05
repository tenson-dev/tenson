import type { DataScope } from "./data-scope";
import type { PermissionCode } from "./permissions";

export interface AuthzDataScopeRule {
  roleId: number;
  roleCode: string;
  dataScope: DataScope;
  customDeptIds: number[];
}

export interface AuthzSnapshot {
  userId: string;
  deptId: number | null;
  deptPath: string | null;
  deptName: string | null;
  isSuperAdmin: boolean;
  roleIds: number[];
  roleCodes: string[];
  permissions: PermissionCode[];
  dataScopes: AuthzDataScopeRule[];
}
