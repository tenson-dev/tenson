import { schema } from "@workspace/db";
import {
  JOB_LOG_STATUSES,
  JOB_TRIGGER_TYPES,
  REDACTED_VALUE,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { defaultLocaleSetting, defaultTimezoneSetting } from "@workspace/shared/settings";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { getSystemRegionalPreferences } from "../../../src/lib/i18n";
import {
  createMailNotificationAdapter,
  type StructuredNotificationLogEntry,
} from "../../../src/lib/mail";
import { createConfigValues } from "../../../src/modules/configs/values";
import { createJobFailureAlertHandler } from "../../../src/modules/jobs/alerts";
import {
  BUILTIN_JOB_HANDLER_KEYS,
  createBuiltinJobHandlerRegistry,
  defineJobHandler,
} from "../../../src/modules/jobs/registry";
import { createSettingsReader } from "../../../src/modules/settings/reader";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

describe("Spec 07-03 — Exhausted-retry failure alerting & credential-free structured-log degradation", () => {
  let harness: ApiTestHarness;
  const observedLocales: Locale[] = [];

  beforeAll(async () => {
    const registry = createBuiltinJobHandlerRegistry();
    registry.register(
      defineJobHandler({
        handlerKey: "test.exhaust-alert",
        name: "测试重试耗尽告警处理器",
        description: "每次执行均抛错，验证中间重试静默与耗尽后单次降级告警",
        payloadSchema: z.object({}).strict(),
        defaultPayload: {},
        payloadHint: "{}",
        async execute(_payload, { locale }) {
          observedLocales.push(locale);
          throw new Error(`Attempt #${observedLocales.length} failed with api_key=leak_me_987`);
        },
      }),
    );

    harness = await createApiTestHarness({
      seed: true,
      jobHandlerRegistry: registry,
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("stays silent on intermediate retries, emits exactly one degraded structured-log alert after exhaustion, and keeps Worker healthy", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const degradedLogs: StructuredNotificationLogEntry[] = [];
    const settings = createSettingsReader(createConfigValues(harness.db, harness.redis));
    expect(
      (
        await admin.json("/api/settings/general", "PATCH", {
          [defaultLocaleSetting.key]: "ja-JP",
          [defaultTimezoneSetting.key]: "Asia/Tokyo",
        })
      ).status,
    ).toBe(200);

    const mailer = createMailNotificationAdapter(
      { provider: "none", from: "" },
      {
        logger: (entry) => {
          degradedLogs.push(entry);
        },
      },
    );

    const mailWorker = harness.mailQueue.startWorker(mailer, ["ops@example.com"]);
    await mailWorker.waitUntilReady();
    const worker = harness.jobsModule.startWorker({
      onFinalFailure: createJobFailureAlertHandler({
        enqueue: (message, logId) => harness.mailQueue.addAlert(message, logId),
        readPreferences: () => getSystemRegionalPreferences(settings),
      }),
    });
    await worker.waitUntilReady();

    try {
      const createRes = await admin.json("/api/monitor/jobs", "POST", {
        name: "三次重试最终告警任务",
        jobGroup: "ops",
        handlerKey: "test.exhaust-alert",
        cronExpression: "0 6 * * *",
        status: SCHEDULED_JOB_STATUSES.PAUSED,
        retryAttempts: 3,
        timeoutMs: 5_000,
      });
      expect(createRes.status).toBe(201);
      const failingJob = (await createRes.json()) as { id: number };

      expect(
        (
          await admin.json(`/api/monitor/jobs/${failingJob.id}/run`, "POST", undefined, {
            "accept-language": "zh-CN",
          })
        ).status,
      ).toBe(202);

      // Wait until first attempt fails -> verify ZERO final-failure alerts fired yet
      await waitForCondition(async () => {
        const rows = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, failingJob.id));
        return rows.filter((r) => r.status === JOB_LOG_STATUSES.FAILED).length >= 1;
      }, 10_000);
      expect(degradedLogs).toHaveLength(0);

      // Wait until all 3 retries exhaust -> exactly ONE degraded alert log is emitted
      await waitForCondition(async () => {
        const rows = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, failingJob.id));
        return (
          rows.filter((r) => r.status === JOB_LOG_STATUSES.FAILED).length === 3 &&
          degradedLogs.length === 1
        );
      }, 20_000);

      expect(observedLocales).toEqual(["zh-CN", "zh-CN", "zh-CN"]);
      expect(degradedLogs).toHaveLength(1);
      const alertLog = degradedLogs[0]!;
      expect(alertLog.event).toBe("mail.degraded");
      expect(String(alertLog.subject)).toContain("三次重试最终告警任务");
      expect(String(alertLog.subject)).toContain("スケジュールジョブ失敗");
      expect(String(alertLog.text)).toContain("失敗日時");
      expect(String(alertLog.text)).toContain("Asia/Tokyo");
      expect(String(alertLog.text)).toContain("3/3");
      expect(String(alertLog.text)).not.toContain("leak_me_987");
      expect(String(alertLog.text)).toContain(REDACTED_VALUE);

      expect(
        (
          await admin.json("/api/settings/general", "PATCH", {
            [defaultLocaleSetting.key]: "en-US",
            [defaultTimezoneSetting.key]: "America/New_York",
          })
        ).status,
      ).toBe(200);
      await harness.db
        .update(schema.sysJobs)
        .set({ status: SCHEDULED_JOB_STATUSES.ENABLED })
        .where(eq(schema.sysJobs.id, failingJob.id));
      const queue = harness.jobsModule.scheduledJobsQueue.getQueue();
      await queue.add(
        "test.exhaust-alert",
        {
          jobId: failingJob.id,
          jobName: "使用在线地区偏好的定时执行",
          jobGroup: "ops",
          handlerKey: "test.exhaust-alert",
          payload: {},
          triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
          timeoutMs: 5_000,
        },
        { attempts: 1 },
      );
      await waitForCondition(() => degradedLogs.length === 2, 10_000);
      expect(observedLocales.at(-1)).toBe("en-US");
      expect(degradedLogs[1]?.subject).toContain("Scheduled job failed");
      expect(degradedLogs[1]?.text).toContain("America/New_York");

      // Worker remains completely healthy and processes a subsequent succeeding job
      const healthyRes = await admin.json("/api/monitor/jobs", "POST", {
        name: "告警后健康巡检验证",
        jobGroup: "ops",
        handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
        cronExpression: "0 7 * * *",
        status: SCHEDULED_JOB_STATUSES.ENABLED,
        retryAttempts: 1,
      });
      expect(healthyRes.status).toBe(201);
      const healthyJob = (await healthyRes.json()) as { id: number };
      const scheduler = await queue.getJobScheduler(`scheduled-job:${healthyJob.id}`);
      expect(scheduler?.tz).toBe("UTC");

      expect((await admin.json(`/api/monitor/jobs/${healthyJob.id}/run`, "POST")).status).toBe(202);
      await waitForCondition(async () => {
        const rows = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, healthyJob.id));
        return rows.some((r) => r.status === JOB_LOG_STATUSES.SUCCESS);
      }, 10_000);
    } finally {
      await worker.close();
      await mailWorker.close();
    }
  });
});
