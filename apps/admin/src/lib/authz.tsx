import { useQuery } from "@tanstack/react-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import type { ApiComponents } from "@workspace/api-client";
import { hasPermissions, type PermissionCheckMode, type PermissionCode } from "@workspace/shared";
import * as React from "react";

import { apiFetchClient } from "./api";

export type AuthzMe = ApiComponents["schemas"]["AuthzMeResponse"];

const SSR_FETCH_TIMEOUT_MS = 5000;

export function authzQueryKey(userId: string) {
  return ["authz", userId] as const;
}

function resolveInternalApiBaseUrl(): string {
  const configured = process.env.API_INTERNAL_URL ?? process.env.API_PROXY_TARGET;
  if (configured && configured.trim().length > 0) {
    return configured.replace(/\/$/, "");
  }
  const port = process.env.API_PORT ?? "3001";
  return `http://127.0.0.1:${port}`;
}

export const fetchCurrentAuthz = createIsomorphicFn()
  .server(async (): Promise<AuthzMe | null> => {
    const cookie = getRequestHeader("cookie");
    if (!cookie) {
      return null;
    }

    const headers: Record<string, string> = { cookie };
    for (const name of ["x-forwarded-for", "x-real-ip", "user-agent", "x-request-id"] as const) {
      const value = getRequestHeader(name);
      if (value) {
        headers[name] = value;
      }
    }

    try {
      const response = await fetch(`${resolveInternalApiBaseUrl()}/api/authz/me`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(SSR_FETCH_TIMEOUT_MS),
      });

      if (!response.ok) {
        return null;
      }

      return (await response.json()) as AuthzMe;
    } catch {
      return null;
    }
  })
  .client(async (): Promise<AuthzMe | null> => {
    try {
      const { data, response } = await apiFetchClient.GET("/api/authz/me");
      if (!response.ok || !data) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  });

export type PermissionGuardDecision = { allowed: true } | { allowed: false; redirectTo: "/403" };

export function evaluatePermissionGuard(
  authz: Pick<AuthzMe, "permissions" | "isSuperAdmin"> | null | undefined,
  required: PermissionCode | readonly PermissionCode[],
  mode: PermissionCheckMode = "ALL",
): PermissionGuardDecision {
  if (!authz) {
    return { allowed: false, redirectTo: "/403" };
  }
  if (!hasPermissions(authz.permissions, authz.isSuperAdmin, required, mode)) {
    return { allowed: false, redirectTo: "/403" };
  }
  return { allowed: true };
}

const AuthzReactContext = React.createContext<AuthzMe | null>(null);

export function AuthzProvider({
  initialAuthz,
  children,
}: {
  initialAuthz: AuthzMe;
  children: React.ReactNode;
}) {
  const query = useQuery({
    queryKey: authzQueryKey(initialAuthz.userId),
    queryFn: async () => {
      const latest = await fetchCurrentAuthz();
      return latest ?? initialAuthz;
    },
    initialData: initialAuthz,
    staleTime: 60_000,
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
