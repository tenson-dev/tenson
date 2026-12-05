import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";

import { apiFetchClient } from "./api";
import type { CurrentSession } from "./auth-guard";

function resolveInternalApiBaseUrl(): string {
  const configured = process.env.API_INTERNAL_URL ?? process.env.API_PROXY_TARGET;
  if (configured && configured.trim().length > 0) {
    return configured.replace(/\/$/, "");
  }
  const port = process.env.API_PORT ?? "3001";
  return `http://127.0.0.1:${port}`;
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

    const headers: Record<string, string> = { cookie };
    const forwardedFor = getRequestHeader("x-forwarded-for");
    if (forwardedFor) {
      headers["x-forwarded-for"] = forwardedFor;
    }
    const userAgent = getRequestHeader("user-agent");
    if (userAgent) {
      headers["user-agent"] = userAgent;
    }

    try {
      const response = await fetch(`${resolveInternalApiBaseUrl()}/api/me`, {
        method: "GET",
        headers,
      });

      if (!response.ok) {
        return null;
      }

      return (await response.json()) as CurrentSession;
    } catch {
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
