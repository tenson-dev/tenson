import { useQuery, useQueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { hasPermissions, type PermissionCheckMode, type PermissionCode } from "@workspace/shared";
import * as React from "react";

import {
  adminAuth,
  type AuthzMe,
  evaluatePermissionGuard,
  type PermissionGuardDecision,
} from "./auth-bootstrap";
import { AUTHZ_QUERY_KEY } from "./query-keys";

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
      throw redirect({ to: decision.redirectTo });
    }
  };
}

export function authzQueryKey(userId: string) {
  return [...AUTHZ_QUERY_KEY, userId] as const;
}

const AuthzReactContext = React.createContext<AuthzMe | null>(null);

export function AuthzProvider({
  initialAuthz,
  onUnauthenticated,
  children,
}: {
  initialAuthz: AuthzMe;
  onUnauthenticated?: () => void;
  children: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const onUnauthenticatedRef = React.useRef(onUnauthenticated);

  React.useEffect(() => {
    onUnauthenticatedRef.current = onUnauthenticated;
  }, [onUnauthenticated]);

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
      if (result.status === "unauthenticated") {
        onUnauthenticatedRef.current?.();
        throw new Error("Session expired or unauthorized");
      }
      // Throw on transient network/5xx failures so TanStack Query retains the latest
      // cached query.data rather than reverting to an older initialAuthz closure.
      throw new Error("Failed to refresh Authorization Snapshot");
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
