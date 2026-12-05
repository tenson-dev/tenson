import { getRequestHeader } from "@tanstack/react-start/server";

export const SSR_FETCH_TIMEOUT_MS = 5000;

export function resolveInternalApiBaseUrl(): string {
  const configured = process.env.API_INTERNAL_URL ?? process.env.API_PROXY_TARGET;
  if (configured && configured.trim().length > 0) {
    return configured.replace(/\/$/, "");
  }
  const port = process.env.API_PORT ?? "3001";
  return `http://127.0.0.1:${port}`;
}

export function buildForwardedHeaders(cookie?: string): Record<string, string> {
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
