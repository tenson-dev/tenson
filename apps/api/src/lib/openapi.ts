import { OpenAPIHono } from "@hono/zod-openapi";
import { ERROR_CODES } from "@workspace/shared";

export interface AppBindings {
  Variables: {
    requestId: string;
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
