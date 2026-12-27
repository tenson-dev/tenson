import { useQuery, useQueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { hasPermissions, type PermissionCheckMode, type PermissionCode } from "@tenson/shared";
import * as React from "react";

import { ApiHttpError } from "../api/api-error";
import { AUTHZ_QUERY_KEY } from "../api/query-keys";
import {
  adminAuth,
  type AuthzMe,
  evaluatePermissionGuard,
  type PermissionGuardDecision,
} from "./auth-bootstrap";

export { type AuthzMe, evaluatePermissionGuard, type PermissionGuardDecision };

/**
 * Reusable TanStack Router `beforeLoad` permission guard redirecting unauthorized users to `/403`.
 */
export function requirePermission(
  required: PermissionCode | readonly PermissionCode[],
  mode: PermissionCheckMode = "ALL",
) {
  return ({ context }: { context: { authz: AuthzMe | null } }) => {
    const decision = evaluatePermissionGuard(context.authz, required, mode);
    if (!decision.allowed) {
      redirect({ throw: true, to: decision.redirectTo });
    }
  };
}

export function authzQueryKey(userId: string) {
  return [...AUTHZ_QUERY_KEY, userId] as const;
}

const AuthzReactContext = React.createContext<AuthzMe | null>(null);

export function AuthzProvider({
  initialAuthz,
  children,
}: {
  initialAuthz: AuthzMe;
  children: React.ReactNode;
}) {
  const queryClient = useQueryClient();

  React.useEffect(() => {
    queryClient.setQueryData(authzQueryKey(initialAuthz.userId), initialAuthz);
  }, [queryClient, initialAuthz]);

  const query = useQuery({
    queryKey: authzQueryKey(initialAuthz.userId),
    queryFn: async () => {
      const result = await adminAuth.refreshAuthz();
      if (result.status === "ok") {
        return result.data;
      }
      // Throw on transient network/5xx failures so TanStack Query retains the latest
      // cached query.data rather than reverting to an older initialAuthz closure.
      if (result.status === "error") throw new ApiHttpError(result.statusCode, result.requestId);
      throw new ApiHttpError(result.status === "unauthenticated" ? 401 : 403, null);
    },
    initialData: initialAuthz,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  return (
    <AuthzReactContext.Provider value={query.data ?? initialAuthz}>
      {children}
    </AuthzReactContext.Provider>
  );
}

export function useAuthz(): AuthzMe | null {
  return React.useContext(AuthzReactContext);
}

export function useHasPermission(
  required: PermissionCode | readonly PermissionCode[],
  mode: PermissionCheckMode = "ALL",
): boolean {
  const authz = useAuthz();
  if (!authz) return false;
  return hasPermissions(authz.permissions, authz.isSuperAdmin, required, mode);
}
