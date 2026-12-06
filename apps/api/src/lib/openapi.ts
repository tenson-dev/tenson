import { OpenAPIHono, z } from "@hono/zod-openapi";
import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "@workspace/auth/server";
import { type AuthzSnapshot, ERROR_CODE_VALUES, ERROR_CODES } from "@workspace/shared";
import type { ErrorResponse } from "@workspace/shared";
import type { Context } from "hono";

import type { AuthContext } from "../middlewares/auth";

export const apiErrorResponseSchema = z
  .object({
    code: z.enum(ERROR_CODE_VALUES),
    message: z.string(),
    requestId: z.string().optional(),
    details: z.unknown().optional(),
  })
  .openapi("ErrorResponse") satisfies z.ZodType<ErrorResponse>;

export interface AuditRedactionDirectives {
  /** Top-level request fields to force-redact (never persisted into `payload.meta`). */
  redactRequestFields?: readonly string[];
  /** Top-level request fields explicitly cleared from route-level fail-closed redaction. */
  allowRequestFields?: readonly string[];
}

export interface AuditDiffCapture {
  before?: unknown;
  after?: unknown;
  meta?: Record<string, unknown>;
  /** Internal redaction directives consumed by audit recording; never persisted to DB. */
  redaction?: AuditRedactionDirectives;
}

export interface AppBindings {
  Variables: {
    requestId: string;
    clientIp?: string | null;
    auth?: AuthContext;
    authz?: AuthzSnapshot;
    auditDiff?: AuditDiffCapture;
  };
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
  return extractClientIp(c.req.raw.headers, [...DEFAULT_TRUSTED_PROXIES]);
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

export const OPENAPI_DOCUMENT_CONFIG = {
  openapi: "3.1.0",
  info: {
    title: "TanStack Admin API",
    version: "0.1.0",
    description: "Standalone Hono OpenAPI 3.1 contract for the TanStack Admin platform.",
  },
} as const;

export function createOpenAPIApp() {
  return new OpenAPIHono<AppBindings>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: "Request validation failed",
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
