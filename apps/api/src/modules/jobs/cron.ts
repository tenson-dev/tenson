import { CronExpressionParser } from "cron-parser";

import { DomainError } from "../../lib/errors";

export type CronValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; message: string };

const MAX_PREVIEW_COUNT = 20;
export const DEFAULT_JOB_TIMEZONE = "UTC" as const;

export function normalizeCronExpression(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/**
 * Validates standard 5-field (minute..dow) or 6-field (second..dow) Cron expressions
 * matching BullMQ Job Scheduler's parser rules.
 */
export function validateCronExpression(raw: string): CronValidationResult {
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
    CronExpressionParser.parse(normalized);
    return { valid: true, normalized };
  } catch (error) {
    return {
      valid: false,
      message: `无效的 Cron 表达式：${error instanceof Error ? error.message : String(error)}`,
    };
  }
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
  const normalized = assertValidCronExpression(expression);
  try {
    const parsed = CronExpressionParser.parse(normalized, { currentDate, tz });
    return parsed.next().toDate();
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
  const normalized = assertValidCronExpression(expression);
  const safeCount = Math.min(MAX_PREVIEW_COUNT, Math.max(1, Math.floor(count)));
  try {
    const parsed = CronExpressionParser.parse(normalized, { currentDate, tz });
    const runs: string[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      runs.push(parsed.next().toDate().toISOString());
    }
    return runs;
  } catch (error) {
    throw DomainError.badRequest(
      `无法预览触发时间：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
