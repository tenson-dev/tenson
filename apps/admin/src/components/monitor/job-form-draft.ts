import type { ApiComponents } from "@workspace/api-client";
import {
  CRON_PRESETS,
  DEFAULT_JOB_GROUP,
  DEFAULT_JOB_RETRY_ATTEMPTS,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@workspace/shared";

import { clampInteger, clampOptionalInteger } from "../../lib/sort-order";

export type ScheduledJobItem = ApiComponents["schemas"]["ScheduledJobItem"];
export type JobHandlerDescriptor = ApiComponents["schemas"]["JobHandlerDescriptor"];

export const DEFAULT_NEW_JOB_TIMEOUT_MS = 60_000;

export type ParsedJobPayloadResult =
  | { ok: true; value: Record<string, unknown> | null }
  | { ok: false; error: string };

export function parseJobPayloadInput(raw: string): ParsedJobPayloadResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "参数载荷必须为合法的 JSON 对象" };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "参数载荷必须为 JSON 对象（例如 {}），不能为数组或基本类型" };
  }

  return { ok: true, value: parsed as Record<string, unknown> };
}

export function formatJobPayloadForEditor(
  payload: Record<string, unknown> | null | undefined,
): string {
  if (!payload) {
    return "";
  }
  return JSON.stringify(payload, null, 2);
}

export interface JobFormDraft {
  name: string;
  jobGroup: string;
  handlerKey: string;
  cronExpression: string;
  payloadText: string;
  status: ScheduledJobStatus;
  retryAttempts: number | null;
  timeoutMs: number | null;
  remark: string;
}

export function buildJobFormInitialValues(
  editing: ScheduledJobItem | null,
  handlers: readonly JobHandlerDescriptor[],
): JobFormDraft {
  const defaultHandler = handlers[0] ?? null;
  return {
    name: editing?.name ?? "",
    jobGroup: editing?.jobGroup ?? DEFAULT_JOB_GROUP,
    handlerKey: editing?.handlerKey ?? defaultHandler?.handlerKey ?? "",
    cronExpression: editing?.cronExpression ?? CRON_PRESETS[1]?.expression ?? "*/5 * * * *",
    payloadText: editing
      ? formatJobPayloadForEditor(editing.payload)
      : formatJobPayloadForEditor(defaultHandler?.defaultPayload ?? null),
    status: editing?.status ?? SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: editing?.retryAttempts ?? DEFAULT_JOB_RETRY_ATTEMPTS,
    // Preserve explicit `null` (no timeout) when editing an existing job; default to 60s on create.
    timeoutMs: editing ? editing.timeoutMs : DEFAULT_NEW_JOB_TIMEOUT_MS,
    remark: editing?.remark ?? "",
  };
}

export type JobSubmitBodyResult =
  | {
      ok: true;
      body: {
        name: string;
        jobGroup: string;
        handlerKey: string;
        cronExpression: string;
        payload: Record<string, unknown> | null;
        status: ScheduledJobStatus;
        retryAttempts: number;
        timeoutMs: number | null;
        remark: string | null;
      };
    }
  | { ok: false; payloadError: string };

export function buildJobSubmitBody(draft: JobFormDraft): JobSubmitBodyResult {
  const parsedPayload = parseJobPayloadInput(draft.payloadText);
  if (!parsedPayload.ok) {
    return { ok: false, payloadError: parsedPayload.error };
  }

  return {
    ok: true,
    body: {
      name: draft.name.trim(),
      jobGroup: draft.jobGroup.trim() || DEFAULT_JOB_GROUP,
      handlerKey: draft.handlerKey,
      cronExpression: draft.cronExpression.trim(),
      payload: parsedPayload.value,
      status: draft.status,
      retryAttempts: clampInteger(
        draft.retryAttempts,
        1,
        MAX_JOB_RETRY_ATTEMPTS,
        DEFAULT_JOB_RETRY_ATTEMPTS,
      ),
      timeoutMs: clampOptionalInteger(draft.timeoutMs, MIN_JOB_TIMEOUT_MS, MAX_JOB_TIMEOUT_MS),
      remark: draft.remark.trim() || null,
    },
  };
}
