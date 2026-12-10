import { createIsomorphicFn } from "@tanstack/react-start";
import {
  getRequestHeader,
  getResponseHeaders,
  setResponseHeader,
} from "@tanstack/react-start/server";
import { type ApiComponents, createApiClient } from "@workspace/api-client";
import { hasPermissions, type PermissionCheckMode, type PermissionCode } from "@workspace/shared";
import { isLocale, isTimeZone, readTimeZoneCookie } from "@workspace/shared/i18n";

import { readPreferenceCookies } from "../i18n/preferences";
import { apiFetchClient } from "./api";
import { sanitizeRedirectTarget } from "./redirect";

export type CurrentSession = ApiComponents["schemas"]["CurrentSessionResponse"];
export type AuthzMe = ApiComponents["schemas"]["AuthzMeResponse"];
export type AdminBootstrap = ApiComponents["schemas"]["MeResponse"];
export type DashboardSession = Omit<AdminBootstrap, "authz">;
export type AuthConfig = ApiComponents["schemas"]["AuthConfigResponse"];

export type ProtectedRouteDecision =
  | {
      allowed: true;
      session: DashboardSession;
      authz: AuthzMe;
    }
  | {
      allowed: false;
      redirectTo: "/login";
      search: {
        redirect?: string;
      };
    };

export type PermissionGuardDecision = { allowed: true } | { allowed: false; redirectTo: "/403" };

export type AuthzRefreshResult =
  | { status: "ok"; data: AuthzMe }
  | { status: "unauthenticated" }
  | { status: "error" };

export interface AuthBootstrapTransport {
  fetchBootstrap: () => Promise<AdminBootstrap | null>;
  fetchAuthz: () => Promise<AuthzRefreshResult>;
  fetchAuthConfig: () => Promise<AuthConfig>;
}

const SSR_FETCH_TIMEOUT_MS = 5000;

export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  captcha: {
    provider: "none",
    siteKey: null,
  },
};

function resolveInternalApiBaseUrl(): string {
  const configured = process.env.API_INTERNAL_URL ?? process.env.API_PROXY_TARGET;
  if (configured && configured.trim().length > 0) {
    return configured.replace(/\/$/, "");
  }
  const port = process.env.API_PORT ?? "3001";
  return `http://127.0.0.1:${port}`;
}

function buildForwardedHeaders(cookie?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (cookie) {
    headers.cookie = cookie;
  }
  const { localeCookie, timezoneCookie } = readPreferenceCookies(cookie);
  const browserLanguage = getRequestHeader("accept-language");
  const explicitTimezone = getRequestHeader("x-timezone");
  const timezone = isTimeZone(explicitTimezone)
    ? explicitTimezone
    : readTimeZoneCookie(timezoneCookie)?.timezone;

  if (isLocale(localeCookie)) headers["accept-language"] = localeCookie;
  // HTML navigation sends the browser's language, so the API can resolve the User's choice first.
  if (browserLanguage) headers["x-browser-accept-language"] = browserLanguage;
  if (timezone) headers["x-timezone"] = timezone;

  for (const name of ["x-forwarded-for", "x-real-ip", "user-agent", "x-request-id"] as const) {
    const value = getRequestHeader(name);
    if (value) {
      headers[name] = value;
    }
  }
  return headers;
}

function createSsrApiClient(cookie?: string) {
  const client = createApiClient({
    baseUrl: resolveInternalApiBaseUrl(),
    headers: buildForwardedHeaders(cookie),
    signal: AbortSignal.timeout(SSR_FETCH_TIMEOUT_MS),
  }).fetchClient;

  client.use({
    onResponse({ response }) {
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) {
        // SSR can claim the daily Session renewal before the browser calls the API.
        setResponseHeader("set-cookie", [...getResponseHeaders().getSetCookie(), ...cookies]);
      }
    },
  });
  return client;
}

export function buildLoginRedirectSearch(locationHref: string): { redirect?: string } {
  const safe = sanitizeRedirectTarget(locationHref, "/");
  return safe === "/" ? {} : { redirect: safe };
}

function isAdminBootstrap(value: unknown): value is AdminBootstrap {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AdminBootstrap>;
  return (
    typeof candidate.userId === "string" &&
    typeof candidate.sessionId === "string" &&
    candidate.authz !== null &&
    typeof candidate.authz === "object" &&
    typeof candidate.authz.userId === "string"
  );
}

export function evaluateProtectedRoute(
  bootstrap: AdminBootstrap | null,
  locationHref: string,
): ProtectedRouteDecision {
  if (!isAdminBootstrap(bootstrap)) {
    return {
      allowed: false,
      redirectTo: "/login",
      search: buildLoginRedirectSearch(locationHref),
    };
  }

  const { authz, ...session } = bootstrap;
  return {
    allowed: true,
    session,
    authz,
  };
}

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

/**
 * Deep Admin auth bootstrap module built over a substitutable transport seam so SSR/HTTP
 * production calls and in-memory tests exercise the exact same guard & bootstrap logic.
 */
export function createAdminAuthBootstrap(transport: AuthBootstrapTransport) {
  return {
    async loadSessionAndAuthz(locationHref: string): Promise<ProtectedRouteDecision> {
      const bootstrap = await transport.fetchBootstrap();
      return evaluateProtectedRoute(bootstrap, locationHref);
    },
    getBootstrap: () => transport.fetchBootstrap(),
    refreshAuthz: () => transport.fetchAuthz(),
    getAuthConfig: () => transport.fetchAuthConfig(),
  };
}

/**
 * Fetches authenticated User, Session, and effective Authorization Snapshot in 1 RTT via `GET /api/me`.
 * Never touches server-side auth, database, or Redis modules directly (ADR-0001 / ADR-0011).
 */
const fetchCurrentBootstrapHttp = createIsomorphicFn()
  .server(async (): Promise<AdminBootstrap | null> => {
    const cookie = getRequestHeader("cookie");
    if (!cookie) {
      return null;
    }

    try {
      const { data, response } = await createSsrApiClient(cookie).GET("/api/me");

      if (response.status === 401 || response.status === 403) {
        return null;
      }

      if (!response.ok) {
        console.error(`[admin:ssr] Unexpected /api/me status: ${response.status}`);
        return null;
      }

      if (!isAdminBootstrap(data)) {
        console.error("[admin:ssr] Malformed /api/me payload missing authz snapshot");
        return null;
      }

      return data;
    } catch (error) {
      console.error("[admin:ssr] Failed to fetch /api/me", error);
      return null;
    }
  })
  .client(async (): Promise<AdminBootstrap | null> => {
    try {
      const { data, response } = await apiFetchClient.GET("/api/me");
      if (!response.ok || !isAdminBootstrap(data)) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  });

const fetchCurrentAuthzHttp = createIsomorphicFn()
  .server(async (): Promise<AuthzRefreshResult> => {
    const cookie = getRequestHeader("cookie");
    if (!cookie) {
      return { status: "unauthenticated" };
    }

    try {
      const { data, response } = await createSsrApiClient(cookie).GET("/api/authz/me");

      if (response.status === 401 || response.status === 403) {
        return { status: "unauthenticated" };
      }

      if (!response.ok || !data) {
        return { status: "error" };
      }

      return { status: "ok", data };
    } catch {
      return { status: "error" };
    }
  })
  .client(async (): Promise<AuthzRefreshResult> => {
    try {
      const { data, response } = await apiFetchClient.GET("/api/authz/me");
      if (response.status === 401 || response.status === 403) {
        return { status: "unauthenticated" };
      }
      if (!response.ok || !data) {
        return { status: "error" };
      }
      return { status: "ok", data };
    } catch {
      return { status: "error" };
    }
  });

const fetchAuthConfigHttp = createIsomorphicFn()
  .server(async (): Promise<AuthConfig> => {
    try {
      const { data, response } = await createSsrApiClient(getRequestHeader("cookie")).GET(
        "/api/auth-config",
      );

      if (!response.ok || !data) {
        return DEFAULT_AUTH_CONFIG;
      }

      return data;
    } catch {
      return DEFAULT_AUTH_CONFIG;
    }
  })
  .client(async (): Promise<AuthConfig> => {
    try {
      const { data, response } = await apiFetchClient.GET("/api/auth-config");
      if (!response.ok || !data) {
        return DEFAULT_AUTH_CONFIG;
      }
      return data;
    } catch {
      return DEFAULT_AUTH_CONFIG;
    }
  });

export const adminAuth = createAdminAuthBootstrap({
  fetchBootstrap: () => fetchCurrentBootstrapHttp(),
  fetchAuthz: () => fetchCurrentAuthzHttp(),
  fetchAuthConfig: () => fetchAuthConfigHttp(),
});
