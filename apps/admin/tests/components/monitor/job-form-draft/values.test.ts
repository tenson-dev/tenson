import {
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import { describe, expect, it } from "vitest";

import {
  buildJobFormInitialValues,
  buildJobSubmitBody,
  type JobHandlerDescriptor,
  reconcileJobHandler,
  type ScheduledJobItem,
} from "@/components/monitor/job-form-draft";

const HANDLERS: JobHandlerDescriptor[] = [
  {
    handlerKey: "system.health-probe",
    name: "系统健康巡检",
    description: "定期检查 PG 与 Redis 连通性",
    defaultPayload: { includeRedis: true },
    payloadHint: '{"includeRedis": true}',
  },
];

const editedJob: ScheduledJobItem = {
  id: 7,
  name: "无超时清理任务",
  jobGroup: "maintenance",
  handlerKey: "another.handler",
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
  createdByArchived: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("Scheduled Job draft", () => {
  it("preserves a stored handler, an empty payload, and an unlimited timeout on edit", () => {
    const draft = buildJobFormInitialValues(editedJob, []);
    expect(reconcileJobHandler(draft, HANDLERS, false)).toBeUndefined();
    expect(buildJobSubmitBody(draft)).toMatchObject({
      handlerKey: "another.handler",
      payload: null,
      timeoutMs: null,
      status: SCHEDULED_JOB_STATUSES.PAUSED,
    });
  });

  it("hydrates a late handler and submits the default payload shown in the draft", () => {
    const initial = buildJobFormInitialValues(null, []);
    expect(reconcileJobHandler(initial, [], false)).toBeUndefined();
    const draft = { ...initial, ...reconcileJobHandler(initial, HANDLERS, false), name: "巡检" };
    expect(draft.handlerKey).toBe("system.health-probe");
    expect(draft.payloadText).toBe('{\n  "includeRedis": true\n}');
    expect(buildJobSubmitBody(draft)).toMatchObject({
      payload: { includeRedis: true },
      timeoutMs: 60_000,
    });
    expect(reconcileJobHandler(draft, HANDLERS, false)).toBeUndefined();
  });

  it("preserves an explicitly cleared payload while the handler list arrives", () => {
    const initial = { ...buildJobFormInitialValues(null, []), name: "巡检", payloadText: "" };
    const draft = { ...initial, ...reconcileJobHandler(initial, HANDLERS, true) };
    expect(buildJobSubmitBody(draft)).toMatchObject({
      handlerKey: "system.health-probe",
      payload: null,
    });
  });

  it.each(["[", "null", "42", "[]", '"text"'])(
    "rejects an edited payload %s instead of overwriting it when handlers arrive",
    (payloadText) => {
      const initial = { ...buildJobFormInitialValues(null, []), name: "巡检", payloadText };
      const draft = { ...initial, ...reconcileJobHandler(initial, HANDLERS, true) };
      expect(draft.payloadText).toBe(payloadText);
      expect(() => buildJobSubmitBody(draft)).toThrow(/validation\.jobPayload/);
    },
  );

  it("normalizes text, retry limits and optional timeouts at submission", () => {
    const draft = {
      ...buildJobFormInitialValues(null, HANDLERS),
      name: "  巡检  ",
      jobGroup: " default ",
      cronExpression: " */5 * * * * ",
      payloadText: '{"dryRun": false}',
      remark: "   ",
    };

    expect(
      buildJobSubmitBody({
        ...draft,
        retryAttempts: MAX_JOB_RETRY_ATTEMPTS + 9,
        timeoutMs: MIN_JOB_TIMEOUT_MS - 500,
      }),
    ).toEqual({
      name: "巡检",
      jobGroup: "default",
      handlerKey: "system.health-probe",
      cronExpression: "*/5 * * * *",
      payload: { dryRun: false },
      status: SCHEDULED_JOB_STATUSES.ENABLED,
      retryAttempts: MAX_JOB_RETRY_ATTEMPTS,
      timeoutMs: MIN_JOB_TIMEOUT_MS,
      remark: null,
    });

    expect(
      buildJobSubmitBody({
        ...draft,
        retryAttempts: 0,
        timeoutMs: MAX_JOB_TIMEOUT_MS + 10_000,
      }),
    ).toMatchObject({
      retryAttempts: 1,
      timeoutMs: MAX_JOB_TIMEOUT_MS,
    });
  });
});
