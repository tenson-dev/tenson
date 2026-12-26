import { type CronExpression, CronExpressionParser } from "cron-parser";

import { DomainError, type ErrorMessageKey } from "../errors";

export type CronValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; messageKey: ErrorMessageKey };

const MAX_PREVIEW_COUNT = 20;
export const DEFAULT_JOB_TIMEZONE = "UTC" as const;

export function normalizeCronExpression(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

type CronParseAttempt =
  | { valid: true; normalized: string; parsed: CronExpression }
  | { valid: false; messageKey: ErrorMessageKey };

function parseCronOnce(
  raw: string,
  options?: { currentDate?: Date; tz?: string },
): CronParseAttempt {
  const normalized = normalizeCronExpression(raw);
  if (!normalized) {
    return { valid: false, messageKey: "errors.cronRequired" };
  }

  const fields = normalized.split(" ");
  if (fields.length !== 5 && fields.length !== 6) {
    return {
      valid: false,
      messageKey: "errors.cronFields",
    };
  }

  try {
    const parsed = CronExpressionParser.parse(normalized, {
      currentDate: options?.currentDate ?? new Date(),
      tz: options?.tz ?? DEFAULT_JOB_TIMEZONE,
    });
    return { valid: true, normalized, parsed };
  } catch {
    return {
      valid: false,
      messageKey: "errors.cronInvalid",
    };
  }
}

/**
 * Validates standard 5-field (minute..dow) or 6-field (second..dow) Cron expressions
 * matching BullMQ Job Scheduler's parser rules.
 */
export function validateCronExpression(raw: string): CronValidationResult {
  const attempt = parseCronOnce(raw);
  if (!attempt.valid) {
    return attempt;
  }
  return { valid: true, normalized: attempt.normalized };
}

export function assertValidCronExpression(raw: string): string {
  const result = validateCronExpression(raw);
  if (!result.valid) {
    throw DomainError.badRequest(result.messageKey);
  }
  return result.normalized;
}

export function computeNextRunAt(
  expression: string,
  currentDate = new Date(),
  tz: string = DEFAULT_JOB_TIMEZONE,
): Date {
  const attempt = parseCronOnce(expression, { currentDate, tz });
  if (!attempt.valid) {
    throw DomainError.badRequest(attempt.messageKey);
  }
  try {
    return attempt.parsed.next().toDate();
  } catch {
    throw DomainError.badRequest("errors.cronNextRunUnavailable");
  }
}

export function previewNextRuns(
  expression: string,
  count = 5,
  currentDate = new Date(),
  tz: string = DEFAULT_JOB_TIMEZONE,
): string[] {
  const preview = previewCronExpression(expression, count, currentDate, tz);
  if (preview.error) {
    throw DomainError.badRequest(preview.error);
  }
  return preview.nextRuns;
}

export function previewCronExpression(
  expression: string,
  count = 5,
  currentDate = new Date(),
  tz: string = DEFAULT_JOB_TIMEZONE,
): {
  valid: boolean;
  normalized: string | null;
  timezone: string;
  nextRuns: string[];
  error: ErrorMessageKey | null;
} {
  const attempt = parseCronOnce(expression, { currentDate, tz });
  if (!attempt.valid) {
    return {
      valid: false,
      normalized: null,
      timezone: tz,
      nextRuns: [],
      error: attempt.messageKey,
    };
  }
  const safeCount = Math.min(MAX_PREVIEW_COUNT, Math.max(1, Math.floor(count)));
  try {
    const nextRuns = attempt.parsed.take(safeCount).map((date) => date.toDate().toISOString());
    return {
      valid: true,
      normalized: attempt.normalized,
      timezone: tz,
      nextRuns,
      error: null,
    };
  } catch {
    return {
      valid: false,
      normalized: null,
      timezone: tz,
      nextRuns: [],
      error: "errors.cronPreviewUnavailable",
    };
  }
}
