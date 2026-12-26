import type { PermissionCheckMode, PermissionCode } from "@tenson/shared";
import type * as React from "react";

import { useHasPermission } from "../../lib/auth/authz";

export interface CanProps {
  permission: PermissionCode | readonly PermissionCode[];
  mode?: PermissionCheckMode;
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Strongly-typed UI Permission gate (ADR-0005).
 * Purely a UX filter — `apps/api` remains the sole authorization enforcement boundary.
 */
export function Can({ permission, mode = "ALL", fallback = null, children }: CanProps) {
  const allowed = useHasPermission(permission, mode);
  return allowed ? children : fallback;
}
