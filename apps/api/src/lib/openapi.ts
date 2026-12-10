import { getConnInfo } from "@hono/node-server/conninfo";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { type AuthzSnapshot, ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import type { Context } from "hono";

import type { CurrentSessionDto } from "../modules/sessions/schema";
import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "./client-ip";

export const apiErrorResponseSchema = z.object(errorResponseSchema.shape).openapi("ErrorResponse");

export function jsonResponse<Schema extends z.ZodType>(description: string, schema: Schema) {
  return { description, content: { "application/json": { schema } } };
}

export function requiredJsonBody<Schema extends z.ZodType>(schema: Schema) {
  return { required: true, content: { "application/json": { schema } } } as const;
}

export interface AppBindings {
  Variables: {
    requestId: string;
    requestStartedNs?: bigint;
    clientIp?: string | null;
    auth?: CurrentSessionDto;
    authz?: AuthzSnapshot;
    preferences?: RegionalPreferences;
    defaultTimezone?: string;
  };
}

/**
 * Best-effort lookup of the direct TCP peer address via `@hono/node-server/conninfo`.
 * Safely returns `null` when running in-process tests via `app.request(...)` without a socket.
 */
export function tryGetRemoteAddress(c: Context<AppBindings>): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/**
 * Returns the once-resolved client IP stored by `app.ts`, falling back to trusted-proxy header
 * extraction only when a middleware is invoked in an isolated unit-test app.
 */
export function resolveRequestClientIp(c: Context<AppBindings>): string | null {
  const cached = c.get("clientIp");
  if (cached !== undefined) {
    return cached;
  }
  return extractClientIp(c.req.raw.headers, [...DEFAULT_TRUSTED_PROXIES], tryGetRemoteAddress(c));
}

/**
 * Resolves the canonical per-actor bucket key (`u:<userId>` when authenticated, `ip:<clientIp>`
 * otherwise), shared across rate-limiting and idempotency middlewares.
 */
export function resolveActorScopeKey(c: Context<AppBindings>): string {
  const auth = c.get("auth");
  if (auth?.userId) {
    return `u:${auth.userId}`;
  }
  return `ip:${resolveRequestClientIp(c) ?? "unknown"}`;
}

export function appendSetCookies(c: Context<AppBindings>, cookies: readonly string[]) {
  // Cookie attributes can contain commas, so forward each Set-Cookie value as a separate field.
  for (const cookie of cookies) {
    c.header("Set-Cookie", cookie, { append: true });
  }
}

export const OPENAPI_DOCUMENT_CONFIG = {
  openapi: "3.1.0",
  info: {
    title: "TanStack Admin API",
    version: "0.1.0",
    description: "Standalone Hono OpenAPI 3.1 contract for the TanStack Admin platform.",
  },
} as const;

function formatValidationErrorMessage(issues: readonly { message: string }[]): string {
  const messages = Array.from(new Set(issues.map((issue) => issue.message.trim()).filter(Boolean)));
  if (messages.length === 0) {
    return "请求参数校验失败";
  }
  return messages.slice(0, 3).join("；");
}

export function createOpenAPIApp() {
  return new OpenAPIHono<AppBindings>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: formatValidationErrorMessage(result.error.issues),
            requestId: c.get("requestId"),
            details: result.error.issues,
          },
          400,
        );
      }
      return undefined;
    },
  });
}
