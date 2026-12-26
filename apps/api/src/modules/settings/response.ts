import { ERROR_CODES } from "@tenson/shared";
import type { Context } from "hono";

import { jsonLocalizedError } from "../../lib/errors";
import { type AppBindings, formatValidationIssues } from "../../lib/http/openapi";
import type { createSettingsService } from "./service";

type SettingsWriteResult = Awaited<ReturnType<ReturnType<typeof createSettingsService>["update"]>>;

export function jsonSettingsResult(
  c: Context<AppBindings>,
  result: SettingsWriteResult,
  body: unknown,
) {
  if (result.valid) return c.json(result.group, 200);
  return jsonLocalizedError(c, 400, (locale) => ({
    code: ERROR_CODES.VALIDATION_ERROR,
    ...formatValidationIssues(result.issues, locale, body),
    messageKey: "errors.invalidInput",
    requestId: c.get("requestId"),
  }));
}
