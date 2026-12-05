import { useQuery, useQueryClient } from "@tanstack/react-query";
import { hasPermissions, type PermissionCheckMode, type PermissionCode } from "@workspace/shared";
import * as React from "react";

import {
  adminAuth,
  type AuthzMe,
  evaluatePermissionGuard,
  type PermissionGuardDecision,
} from "./auth-bootstrap";

export { type AuthzMe, evaluatePermissionGuard, type PermissionGuardDecision };

export function authzQueryKey(userId: string) {
  return ["authz", userId] as const;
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
      const latest = await adminAuth.refreshAuthz();
      return latest ?? initialAuthz;
    },
    initialData: initialAuthz,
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
