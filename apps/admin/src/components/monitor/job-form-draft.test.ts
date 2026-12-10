import {
  CRON_PRESETS,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import { describe, expect, it } from "vitest";

import {
  buildJobFormInitialValues,
  buildJobSubmitBody,
  DEFAULT_NEW_JOB_TIMEOUT_MS,
  formatJobPayloadForEditor,
  type JobHandlerDescriptor,
  parseJobPayloadInput,
  type ScheduledJobItem,
} from "./job-form-draft";

const SAMPLE_HANDLERS: JobHandlerDescriptor[] = [
  {
    handlerKey: "system.health-probe",
    name: "系统健康巡检",
    description: "定期检查 PG 与 Redis 连通性",
    defaultPayload: { includeRedis: true },
    payloadHint: '{"includeRedis": true}',
  },
];

describe("Scheduled Job form draft, payload parsing, and Cron presets", () => {
  it("parses empty strings as null and valid JSON objects cleanly", () => {
    expect(parseJobPayloadInput("")).toEqual({ ok: true, value: null });
    expect(parseJobPayloadInput("   \n ")).toEqual({ ok: true, value: null });
    expect(parseJobPayloadInput('{"includeRedis": true, "retentionDays": 7}')).toEqual({
      ok: true,
      value: { includeRedis: true, retentionDays: 7 },
    });
  });

  it("rejects malformed JSON and non-object JSON values", () => {
    expect(parseJobPayloadInput("{bad json").ok).toBe(false);
    expect(parseJobPayloadInput("[1, 2, 3]").ok).toBe(false);
    expect(parseJobPayloadInput('"plain-string"').ok).toBe(false);
    expect(parseJobPayloadInput("42").ok).toBe(false);
    expect(parseJobPayloadInput("null").ok).toBe(false);
  });

  it("defaults timeoutMs to 60s on create but preserves explicit null timeoutMs when editing", () => {
    const createDraft = buildJobFormInitialValues(null, SAMPLE_HANDLERS);
    expect(createDraft.timeoutMs).toBe(DEFAULT_NEW_JOB_TIMEOUT_MS);
    expect(createDraft.handlerKey).toBe("system.health-probe");
    expect(createDraft.payloadText).toContain('"includeRedis": true');

    const existingWithNullTimeout: ScheduledJobItem = {
      id: 7,
      name: "无超时清理任务",
      jobGroup: "maintenance",
      handlerKey: "system.health-probe",
      builtinKey: null,
      handlerName: "系统健康巡检",
      cronExpression: "0 3 * * *",
      payload: null,
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      retryAttempts: 2,
      timeoutMs: null,
      remark: null,
      nextRunAt: null,
      createdBy: null,
      createdByName: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const editDraft = buildJobFormInitialValues(existingWithNullTimeout, SAMPLE_HANDLERS);
    expect(editDraft.timeoutMs).toBeNull();
    expect(editDraft.status).toBe(SCHEDULED_JOB_STATUSES.PAUSED);
    expect(editDraft.payloadText).toBe("");
  });

  it("normalizes retryAttempts and optional timeoutMs into valid API bounds on submit", () => {
    const result = buildJobSubmitBody({
      name: "  巡检  ",
      jobGroup: "  ",
      handlerKey: "system.health-probe",
      cronExpression: " */5 * * * * ",
      payloadText: '{"dryRun": false}',
      status: SCHEDULED_JOB_STATUSES.ENABLED,
      retryAttempts: MAX_JOB_RETRY_ATTEMPTS + 9,
      timeoutMs: MIN_JOB_TIMEOUT_MS - 500,
      remark: "   ",
    });

    expect(result).toEqual({
      ok: true,
      body: {
        name: "巡检",
        jobGroup: "default",
        handlerKey: "system.health-probe",
        cronExpression: "*/5 * * * *",
        payload: { dryRun: false },
        status: SCHEDULED_JOB_STATUSES.ENABLED,
        retryAttempts: MAX_JOB_RETRY_ATTEMPTS,
        timeoutMs: MIN_JOB_TIMEOUT_MS,
        remark: null,
      },
    });

    const overMax = buildJobSubmitBody({
      name: "任务",
      jobGroup: "ops",
      handlerKey: "system.health-probe",
      cronExpression: "0 * * * *",
      payloadText: "",
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      retryAttempts: 0,
      timeoutMs: MAX_JOB_TIMEOUT_MS + 10_000,
      remark: "note",
    });
    expect(overMax.ok && overMax.body.retryAttempts).toBe(1);
    expect(overMax.ok && overMax.body.timeoutMs).toBe(MAX_JOB_TIMEOUT_MS);
  });

  it("formats payloads deterministically and provides valid 5-field Cron presets", () => {
    expect(formatJobPayloadForEditor(null)).toBe("");
    expect(formatJobPayloadForEditor({ dryRun: false })).toBe('{\n  "dryRun": false\n}');
    expect(CRON_PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const preset of CRON_PRESETS) {
      expect(preset.expression.trim().split(/\s+/)).toHaveLength(5);
      expect(preset.label.length).toBeGreaterThan(0);
    }
  });
});
