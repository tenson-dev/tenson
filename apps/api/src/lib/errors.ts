import {
  ERROR_CODES,
  type ErrorCode,
  type ChatRejection,
  type MessageParams,
  type ValidationKey,
} from "@tenson/shared";
import { DEFAULT_LOCALE, type Locale } from "@tenson/shared/i18n";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type errorMessages from "../i18n/messages/zh-CN/errors";
import { createApiTranslator, getRequestPreferences } from "./http/i18n";
import type { AppBindings } from "./http/openapi";

export type ErrorMessageKey = `errors.${keyof typeof errorMessages}` | ValidationKey;

export function localizeError(
  locale: Locale,
  key: ErrorMessageKey,
  params?: MessageParams,
): string {
  return createApiTranslator(locale)(key, params);
}

export class DomainError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ErrorCode,
    readonly messageKey: ErrorMessageKey,
    readonly messageParams?: MessageParams,
    options?: ErrorOptions,
  ) {
    super(localizeError(DEFAULT_LOCALE, messageKey, messageParams), options);
    this.name = "DomainError";
  }

  static badRequest(key: ErrorMessageKey, params?: MessageParams) {
    return new DomainError(400, ERROR_CODES.VALIDATION_ERROR, key, params);
  }

  static forbidden(key: ErrorMessageKey, params?: MessageParams) {
    return new DomainError(403, ERROR_CODES.FORBIDDEN, key, params);
  }

  static notFound(key: ErrorMessageKey, params?: MessageParams) {
    return new DomainError(404, ERROR_CODES.NOT_FOUND, key, params);
  }

  static conflict(key: ErrorMessageKey, params?: MessageParams) {
    return new DomainError(409, ERROR_CODES.CONFLICT, key, params);
  }
}

export interface ResolvedHttpError {
  status: ContentfulStatusCode;
  code: ErrorCode;
  message: string;
  messageKey: ErrorMessageKey;
  messageParams?: MessageParams;
}

export function extractPgErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string" && /^\d{5}$/.test(direct)) {
    return direct;
  }
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === "string" && /^\d{5}$/.test(causeCode)) {
      return causeCode;
    }
  }
  return null;
}

export function extractPgConstraintName(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const direct = err as { constraint?: unknown; constraint_name?: unknown };
  if (typeof direct.constraint === "string" && direct.constraint.length > 0) {
    return direct.constraint;
  }
  if (typeof direct.constraint_name === "string" && direct.constraint_name.length > 0) {
    return direct.constraint_name;
  }
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = cause as { constraint?: unknown; constraint_name?: unknown };
    if (typeof nested.constraint === "string" && nested.constraint.length > 0) {
      return nested.constraint;
    }
    if (typeof nested.constraint_name === "string" && nested.constraint_name.length > 0) {
      return nested.constraint_name;
    }
  }
  return null;
}

const defaultErrorKeys = {
  BAD_REQUEST: "errors.badRequest",
  VALIDATION_ERROR: "errors.invalidInput",
  UNAUTHORIZED: "errors.unauthorized",
  FORBIDDEN: "errors.forbidden",
  NOT_FOUND: "errors.notFound",
  CONFLICT: "errors.conflict",
  RATE_LIMITED: "errors.rateLimited",
  INTERNAL_ERROR: "errors.internal",
  SERVICE_UNAVAILABLE: "errors.unavailable",
} as const satisfies Record<ErrorCode, ErrorMessageKey>;

export function mapStatusToErrorCode(status: number): ErrorCode {
  switch (status) {
    case 400:
    case 413:
    case 415:
      return ERROR_CODES.BAD_REQUEST;
    case 422:
      return ERROR_CODES.VALIDATION_ERROR;
    case 401:
      return ERROR_CODES.UNAUTHORIZED;
    case 403:
      return ERROR_CODES.FORBIDDEN;
    case 404:
      return ERROR_CODES.NOT_FOUND;
    case 409:
      return ERROR_CODES.CONFLICT;
    case 429:
      return ERROR_CODES.RATE_LIMITED;
    case 503:
      return ERROR_CODES.SERVICE_UNAVAILABLE;
    default:
      return ERROR_CODES.INTERNAL_ERROR;
  }
}

/** Resolves the public response and the status recorded in Audit Log from the same error. */
export function resolveHttpError(err: unknown, locale: Locale): ResolvedHttpError {
  const resolve = (
    status: ContentfulStatusCode,
    code: ErrorCode,
    messageKey: ErrorMessageKey = defaultErrorKeys[code],
    messageParams?: MessageParams,
  ): ResolvedHttpError => ({
    status,
    code,
    messageKey,
    message: localizeError(locale, messageKey, messageParams),
    messageParams,
  });

  if (err instanceof DomainError) {
    return resolve(err.status, err.code, err.messageKey, err.messageParams);
  }

  if (err instanceof HTTPException) {
    const status = err.status >= 400 ? (err.status as ContentfulStatusCode) : 500;
    return resolve(status, mapStatusToErrorCode(status));
  }

  const pgCode = extractPgErrorCode(err);
  if (pgCode === "23505") return resolve(409, ERROR_CODES.CONFLICT, "errors.duplicateResource");
  if (pgCode === "23503") return resolve(409, ERROR_CODES.CONFLICT, "errors.relatedResource");
  return resolve(500, ERROR_CODES.INTERNAL_ERROR);
}

export function jsonLocalizedError<Body extends object, Status extends ContentfulStatusCode>(
  c: Context<AppBindings>,
  status: Status,
  render: (locale: Locale) => Body,
) {
  if (status >= 400 && status < 500) c.set("renderLocalizedError", render);
  return c.json(render(getRequestPreferences(c).locale), status);
}

export function jsonHttpError<Status extends ContentfulStatusCode>(
  c: Context<AppBindings>,
  status: Status,
  code: ErrorCode,
  messageKey: ErrorMessageKey = defaultErrorKeys[code],
  messageParams?: MessageParams,
  details?: ChatRejection,
) {
  const requestId = c.get("requestId");
  return jsonLocalizedError(c, status, (locale) => ({
    code,
    message: localizeError(locale, messageKey, messageParams),
    messageKey,
    messageParams,
    requestId,
    ...details,
  }));
}
