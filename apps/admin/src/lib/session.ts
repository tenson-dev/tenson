import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import type { ApiComponents } from "@workspace/api-client";

import { apiFetchClient } from "./api";
import type { CurrentSession } from "./auth-guard";

export type AuthConfig = ApiComponents["schemas"]["AuthConfigResponse"];

const DEFAULT_AUTH_CONFIG: AuthConfig = {
  captcha: {
    provider: "none",
    siteKey: null,
  },
};

const SSR_FETCH_TIMEOUT_MS = 5000;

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
  for (const name of ["x-forwarded-for", "x-real-ip", "user-agent", "x-request-id"] as const) {
    const value = getRequestHeader(name);
    if (value) {
      headers[name] = value;
    }
  }
  return headers;
}

/**
 * Fetches the authenticated User + Session context via `GET /api/me`.
 * - On SSR: forwards the incoming browser `Cookie` header directly to `apps/api` over loopback/internal network.
 * - On Client: uses the same-origin `@workspace/api-client` with `credentials: "include"`.
 * Never touches server-side auth, database, or Redis modules directly (ADR-0001 / ADR-0003).
 */
export const fetchCurrentSession = createIsomorphicFn()
  .server(async (): Promise<CurrentSession | null> => {
    const cookie = getRequestHeader("cookie");
    if (!cookie) {
      return null;
    }

    try {
      const response = await fetch(`${resolveInternalApiBaseUrl()}/api/me`, {
        method: "GET",
        headers: buildForwardedHeaders(cookie),
        signal: AbortSignal.timeout(SSR_FETCH_TIMEOUT_MS),
      });

      if (response.status === 401 || response.status === 403) {
        return null;
      }

      if (!response.ok) {
        console.error(`[admin:ssr] Unexpected /api/me status: ${response.status}`);
        return null;
      }

      return (await response.json()) as CurrentSession;
    } catch (error) {
      console.error("[admin:ssr] Failed to fetch /api/me", error);
      return null;
    }
  })
  .client(async (): Promise<CurrentSession | null> => {
    try {
      const { data, response } = await apiFetchClient.GET("/api/me");
      if (!response.ok || !data) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  });

/**
 * Fetches public runtime auth UI settings (e.g., Turnstile siteKey) from `apps/api` so prebuilt
 * production `admin` images remain synchronized with backend CAPTCHA configuration.
 */
export const fetchAuthConfig = createIsomorphicFn()
  .server(async (): Promise<AuthConfig> => {
    try {
      const response = await fetch(`${resolveInternalApiBaseUrl()}/api/auth-config`, {
        method: "GET",
        headers: buildForwardedHeaders(),
        signal: AbortSignal.timeout(SSR_FETCH_TIMEOUT_MS),
      });

      if (!response.ok) {
        return DEFAULT_AUTH_CONFIG;
      }

      return (await response.json()) as AuthConfig;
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
