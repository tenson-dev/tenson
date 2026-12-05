import { ERROR_CODES, type ErrorCode } from "@workspace/shared";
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
