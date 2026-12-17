import { getConnInfo } from "@hono/node-server/conninfo";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type AuthzSnapshot,
  ERROR_CODES,
  errorResponseSchema,
  formatValidationIssue,
} from "@workspace/shared";
import type { Locale, RegionalPreferences } from "@workspace/shared/i18n";
import type { Context } from "hono";
import type { $ZodIssue } from "zod/v4/core";

import type { CurrentSessionDto } from "../modules/sessions/schema";
import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "./client-ip";
import { jsonLocalizedError } from "./errors";
import { createApiTranslator } from "./i18n";

export const apiErrorResponseSchema = z.object(errorResponseSchema.shape).openapi("ErrorResponse");

export function jsonResponse<Schema extends z.ZodType>(description: string, schema: Schema) {
  return { description, content: { "application/json": { schema } } };
}

export type ApiErrorStatus = 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429 | 503;

const STANDARD_ERROR_DESCRIPTIONS: Record<ApiErrorStatus, string> = {
  400: "Validation or domain rule error",
  401: "Unauthenticated",
  402: "Monthly quota exhausted",
  403: "Forbidden",
  404: "Resource not found",
  409: "Conflict",
  413: "Payload too large",
  429: "Rate limit exceeded",
  503: "Service unavailable",
};

type ErrorResponseEntry = ReturnType<typeof jsonResponse<typeof apiErrorResponseSchema>>;

/**
 * Generates typed OpenAPI error response entries for standard 4xx status codes so routes do not
 * duplicate `apiErrorResponseSchema` blocks across every endpoint (ADR-0002).
 */
export function errorResponses<const T extends readonly ApiErrorStatus[]>(
  ...statuses: T
): Record<T[number], ErrorResponseEntry> {
  const entries = {} as Record<T[number], ErrorResponseEntry>;
  for (const status of statuses) {
    entries[status as T[number]] = jsonResponse(
      STANDARD_ERROR_DESCRIPTIONS[status],
      apiErrorResponseSchema,
    );
  }
  return entries;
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
    apiKeyId?: string;
    authz?: AuthzSnapshot;
    preferences?: RegionalPreferences;
    defaultPreferences?: RegionalPreferences;
    renderLocalizedError?: (locale: Locale) => object;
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
 * otherwise). Bearer requests share the owning User's rate limits.
 */
export function resolveActorScopeKey(c: Context<AppBindings>): string {
  const userId = c.get("auth")?.userId ?? c.get("authz")?.userId;
  if (userId) {
    return `u:${userId}`;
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

const validationSeparators = { "zh-CN": "；", "en-US": "; ", "ja-JP": "。" } as const;

function readIssueInput(input: unknown, path: readonly PropertyKey[]): unknown {
  for (const key of path) {
    if (input === null || typeof input !== "object" || !Object.hasOwn(input, key)) {
      return undefined;
    }
    input = Reflect.get(input, key);
  }
  return input;
}

export function formatValidationIssues(
  issues: readonly $ZodIssue[],
  locale: Locale,
  input: unknown,
) {
  const translate = createApiTranslator(locale);
  const translateIssue = (
    issue: $ZodIssue,
    parent: unknown,
  ): { message: string; [key: string]: unknown } => {
    // Structural messages need the input type, but issue details only expose public metadata.
    const { input: _input, ...publicIssue } = issue;
    const value = readIssueInput(parent, issue.path);
    const message = formatValidationIssue(issue, locale, translate, value);
    if (issue.code === "invalid_union") {
      return {
        ...publicIssue,
        message,
        errors: issue.errors.map((branch) => branch.map((error) => translateIssue(error, value))),
      };
    }
    if (issue.code === "invalid_key" || issue.code === "invalid_element") {
      return {
        ...publicIssue,
        message,
        issues: issue.issues.map((error) => translateIssue(error, value)),
      };
    }
    return { ...publicIssue, message };
  };
  const details = issues.map((issue) => translateIssue(issue, input));
  const messages = Array.from(
    new Set(details.map((issue) => issue.message.trim()).filter(Boolean)),
  );
  const separator = validationSeparators[locale];
  const message =
    messages
      .slice(0, 3)
      .map((entry, index, items) =>
        locale === "ja-JP" && index < items.length - 1 ? entry.replace(/。$/u, "") : entry,
      )
      .join(separator) || translate("errors.invalidInput");
  return { message, details };
}

export function createOpenAPIApp() {
  return new OpenAPIHono<AppBindings>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const input = "data" in result ? result.data : undefined;
        const requestId = c.get("requestId");
        return jsonLocalizedError(c, 400, (locale) => ({
          code: ERROR_CODES.VALIDATION_ERROR,
          ...formatValidationIssues(result.error.issues, locale, input),
          messageKey: "errors.invalidInput",
          requestId,
        }));
      }
      return undefined;
    },
  });
}
