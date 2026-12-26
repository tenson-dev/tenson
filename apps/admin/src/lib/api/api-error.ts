import { type ErrorResponse, errorResponseSchema, type ValidationKey } from "@tenson/shared";

import { getBrowserPresentation } from "../../i18n/browser-regional-preferences";
import type { RegionalPresentation } from "../../i18n/regional-preferences-controller";

const validationSeparators = { "zh-CN": "；", "en-US": "; ", "ja-JP": "。" } as const;

export class ApiHttpError extends Error {
  readonly requestId: string | null;

  constructor(
    readonly statusCode: number,
    requestId: string | null,
    readonly body?: unknown,
  ) {
    const error = errorResponseSchema.safeParse(body).data;
    super(error?.message ?? `Failed to load the Admin Session or data (HTTP ${statusCode})`);
    this.name = "ApiHttpError";
    // Query consumers use the OpenAPI ErrorResponse fields to select recovery actions.
    Object.assign(this, error);
    this.requestId = error?.requestId ?? requestId;
  }

  static fromPayload(response: Response, body: unknown) {
    return new ApiHttpError(response.status, response.headers.get("x-request-id"), body);
  }

  static async fromResponse(response: Response) {
    return ApiHttpError.fromPayload(response, await response.json().catch(() => undefined));
  }
}

function readMessage(
  error: unknown,
  translate: RegionalPresentation["translate"],
): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const message =
    "message" in error && typeof error.message === "string" ? error.message.trim() : "";
  const key =
    "messageKey" in error && typeof error.messageKey === "string" ? error.messageKey : message;
  if (key.startsWith("validation.") && translate.has(key as ValidationKey)) {
    const params = errorResponseSchema.shape.messageParams.safeParse(
      "messageParams" in error ? error.messageParams : "params" in error ? error.params : undefined,
    );
    return translate(key as ValidationKey, params.data);
  }
  return message || undefined;
}

export function formatApiErrorMessage(
  error: unknown,
  fallback: string,
  { locale, translate } = getBrowserPresentation(),
): string {
  if (error instanceof TypeError) return translate("shell.networkError");
  if (error instanceof ApiHttpError) {
    if (error.statusCode === 403) fallback = translate("shell.forbiddenTitle");
    error = error.body;
  }

  if (error && typeof error === "object" && "details" in error && Array.isArray(error.details)) {
    const messages = new Set(
      error.details
        .map((detail) => readMessage(detail, translate))
        .filter((message) => message !== undefined),
    );
    if (messages.size > 0) {
      return [...messages]
        .map((message, index) =>
          locale === "ja-JP" && index < messages.size - 1 ? message.replace(/。$/u, "") : message,
        )
        .join(validationSeparators[locale]);
    }
  }

  return readMessage(error, translate) ?? fallback;
}

export function formatResponseErrorMessage(
  status: number,
  error: unknown,
  fallbackPrefix: string,
  resolveMessage?: (status: number, error: ErrorResponse) => string | undefined,
): string {
  const presentation = getBrowserPresentation();
  const fallback = presentation.translate("transfer.httpError", {
    message: fallbackPrefix,
    status,
  });
  if (resolveMessage) {
    const parsed = errorResponseSchema.safeParse(error);
    if (parsed.success) {
      const message = resolveMessage(status, parsed.data);
      // Keep the action-specific summary for errors without more precise field explanations.
      if (message)
        return formatApiErrorMessage({ ...parsed.data, message }, fallback, presentation);
    }
  }
  return formatApiErrorMessage(error, fallback, presentation);
}
