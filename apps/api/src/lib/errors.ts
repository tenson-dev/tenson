import { AuthorizationGuardError } from "@workspace/db";
import { ERROR_CODES, type ErrorCode } from "@workspace/shared";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class DomainError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ErrorCode;

  constructor(status: ContentfulStatusCode, code: ErrorCode, message: string) {
    super(message);
    this.name = "DomainError";
    this.status = status;
    this.code = code;
  }

  static badRequest(message: string) {
    return new DomainError(400, ERROR_CODES.VALIDATION_ERROR, message);
  }

  static forbidden(message: string) {
    return new DomainError(403, ERROR_CODES.FORBIDDEN, message);
  }

  static notFound(message: string) {
    return new DomainError(404, ERROR_CODES.NOT_FOUND, message);
  }

  static conflict(message: string) {
    return new DomainError(409, ERROR_CODES.CONFLICT, message);
  }
}

export interface ResolvedHttpError {
  status: ContentfulStatusCode;
  code: ErrorCode;
  message: string;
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

function extractBetterAuthApiError(
  err: unknown,
): { status: ContentfulStatusCode; message: string } | null {
  if (!err || typeof err !== "object") return null;
  const candidate = err as {
    name?: unknown;
    statusCode?: unknown;
    body?: { message?: unknown };
    message?: unknown;
  };
  if (
    candidate.name === "APIError" &&
    typeof candidate.statusCode === "number" &&
    candidate.statusCode >= 400 &&
    candidate.statusCode < 500
  ) {
    const bodyMessage =
      typeof candidate.body?.message === "string" && candidate.body.message.length > 0
        ? candidate.body.message
        : typeof candidate.message === "string" && candidate.message.length > 0
          ? candidate.message
          : "Authentication request failed";
    return {
      status: candidate.statusCode as ContentfulStatusCode,
      message: bodyMessage,
    };
  }
  return null;
}

export function mapStatusToErrorCode(status: number): ErrorCode {
  switch (status) {
    case 400:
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

/**
 * Single source of truth resolving any thrown error into its HTTP status, `ErrorCode`, and
 * public message — shared by `app.onError` and `auditLog` so logged status codes never drift
 * from responses sent to clients.
 */
export function resolveHttpError(err: unknown): ResolvedHttpError {
  if (err instanceof DomainError) {
    return { status: err.status, code: err.code, message: err.message };
  }

  if (err instanceof AuthorizationGuardError) {
    const status: ContentfulStatusCode =
      err.code === "FORBIDDEN" ? 403 : err.code === "CONFLICT" ? 409 : 400;
    return { status, code: err.code, message: err.message };
  }

  if (err instanceof HTTPException) {
    const status: ContentfulStatusCode =
      err.status >= 400 ? (err.status as ContentfulStatusCode) : 500;
    return {
      status,
      code: mapStatusToErrorCode(status),
      message: err.message || "Request failed",
    };
  }

  const betterAuthError = extractBetterAuthApiError(err);
  if (betterAuthError) {
    return {
      status: betterAuthError.status,
      code: mapStatusToErrorCode(betterAuthError.status),
      message: betterAuthError.message,
    };
  }

  const pgCode = extractPgErrorCode(err);
  if (pgCode === "23505") {
    return {
      status: 409,
      code: ERROR_CODES.CONFLICT,
      message: "资源已存在或违反唯一性约束",
    };
  }
  if (pgCode === "23503") {
    return {
      status: 409,
      code: ERROR_CODES.CONFLICT,
      message: "存在关联数据约束，操作无法完成",
    };
  }

  return {
    status: 500,
    code: ERROR_CODES.INTERNAL_ERROR,
    message: "Internal server error",
  };
}
