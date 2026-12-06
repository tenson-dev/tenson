import { type CronExpression, CronExpressionParser } from "cron-parser";

import { DomainError } from "../../lib/errors";

export type CronValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; message: string };

const MAX_PREVIEW_COUNT = 20;
export const DEFAULT_JOB_TIMEZONE = "UTC" as const;

export function normalizeCronExpression(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

type CronParseAttempt =
  | { valid: true; normalized: string; parsed: CronExpression }
  | { valid: false; message: string };

function parseCronOnce(
  raw: string,
  options?: { currentDate?: Date; tz?: string },
): CronParseAttempt {
  const normalized = normalizeCronExpression(raw);
  if (!normalized) {
    return { valid: false, message: "Cron 表达式不能为空" };
  }

  const fields = normalized.split(" ");
  if (fields.length !== 5 && fields.length !== 6) {
    return {
      valid: false,
      message: "Cron 表达式必须为标准 5 段（分 时 日 月 周）或 6 段（含秒）格式",
    };
  }

  try {
    const parsed = CronExpressionParser.parse(normalized, {
      currentDate: options?.currentDate ?? new Date(),
      tz: options?.tz ?? DEFAULT_JOB_TIMEZONE,
    });
    return { valid: true, normalized, parsed };
  } catch (error) {
    return {
      valid: false,
      message: `无效的 Cron 表达式：${error instanceof Error ? error.message : String(error)}`,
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
    throw DomainError.badRequest(result.message);
  }
  return result.normalized;
}

export function computeNextRunAt(
  expression: string,
  currentDate = new Date(),
  tz = DEFAULT_JOB_TIMEZONE,
): Date {
  const attempt = parseCronOnce(expression, { currentDate, tz });
  if (!attempt.valid) {
    throw DomainError.badRequest(attempt.message);
  }
  try {
    return attempt.parsed.next().toDate();
  } catch (error) {
    throw DomainError.badRequest(
      `无法计算下次触发时间：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function previewNextRuns(
  expression: string,
  count = 5,
  currentDate = new Date(),
  tz = DEFAULT_JOB_TIMEZONE,
): string[] {
  const attempt = parseCronOnce(expression, { currentDate, tz });
  if (!attempt.valid) {
    throw DomainError.badRequest(attempt.message);
  }
  const safeCount = Math.min(MAX_PREVIEW_COUNT, Math.max(1, Math.floor(count)));
  try {
    const runs: string[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      runs.push(attempt.parsed.next().toDate().toISOString());
    }
    return runs;
  } catch (error) {
    throw DomainError.badRequest(
      `无法预览触发时间：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function previewCronExpression(
  expression: string,
  count = 5,
  currentDate = new Date(),
  tz = DEFAULT_JOB_TIMEZONE,
): {
  valid: boolean;
  normalized: string | null;
  timezone: string;
  nextRuns: string[];
  error: string | null;
} {
  const attempt = parseCronOnce(expression, { currentDate, tz });
  if (!attempt.valid) {
    return {
      valid: false,
      normalized: null,
      timezone: tz,
      nextRuns: [],
      error: attempt.message,
    };
  }
  const safeCount = Math.min(MAX_PREVIEW_COUNT, Math.max(1, Math.floor(count)));
  try {
    const nextRuns: string[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      nextRuns.push(attempt.parsed.next().toDate().toISOString());
    }
    return {
      valid: true,
      normalized: attempt.normalized,
      timezone: tz,
      nextRuns,
      error: null,
    };
  } catch (error) {
    return {
      valid: false,
      normalized: null,
      timezone: tz,
      nextRuns: [],
      error: `无法预览触发时间：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
