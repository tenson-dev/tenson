import { OpenAPIHono, z } from "@hono/zod-openapi";
import { type AuthzSnapshot, ERROR_CODE_VALUES, ERROR_CODES } from "@workspace/shared";
import type { ErrorResponse } from "@workspace/shared";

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
    auth?: AuthContext;
    authz?: AuthzSnapshot;
    auditDiff?: AuditDiffCapture;
  };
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
