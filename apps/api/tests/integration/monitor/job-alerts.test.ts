import { schema } from "@tenson/db";
import {
  DATA_SCOPES,
  PERMISSIONS,
  JOB_LOG_STATUSES,
  JOB_TRIGGER_TYPES,
  REDACTED_VALUE,
  SCHEDULED_JOB_STATUSES,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { defaultLocaleSetting, defaultTimezoneSetting } from "@tenson/shared/settings";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { parseWorkerEnv } from "../../../src/env";
import {
  type MailMessage,
  type StructuredNotificationLogEntry,
  createMailNotificationAdapter,
} from "../../../src/lib/infra/mail";
import { createBackgroundRuntime } from "../../../src/lib/runtime/background-runtime";
import {
  BUILTIN_JOB_HANDLER_KEYS,
  createBuiltinJobHandlerRegistry,
  defineJobHandler,
} from "../../../src/modules/jobs/registry";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_BASE_URL,
  waitForCondition,
} from "../../support/harness";

describe("Scheduled Job failure notifications", () => {
  let harness: ApiTestHarness;
  const observedLocales: Locale[] = [];

  beforeAll(async () => {
    const registry = createBuiltinJobHandlerRegistry();
    registry.register(
      defineJobHandler({
        handlerKey: "test.exhaust-alert",
        name: "测试重试耗尽告警处理器",
        description: "每次执行均抛错，验证中间重试静默与耗尽后单次告警",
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

  it("sends a single localized alert after retries only to active human monitors with log details restricted to log readers", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const sent: MailMessage[] = [];
    expect(
      (
        await admin.json("/api/settings/general", "PATCH", {
          [defaultLocaleSetting.key]: "ja-JP",
          [defaultTimezoneSetting.key]: "Asia/Tokyo",
        })
      ).status,
    ).toBe(200);

    async function role(code: string, permission: string) {
      const res = await admin.json("/api/roles", "POST", {
        code,
        name: code,
        dataScope: DATA_SCOPES.SELF,
        permissionCodes: [permission],
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: number }).id;
    }
    const readers = await role("log_reader", PERMISSIONS.MONITOR_JOB_LOG_LIST);
    const monitors = await role("job_monitor", PERMISSIONS.MONITOR_JOB_LIST);
    async function provision(username: string, roleIds = [readers], service = false) {
      const res = await admin.json(service ? "/api/service-accounts" : "/api/users", "POST", {
        username,
        name: username,
        email: username + "@example.test",
        deptId: harness.seeded!.rootDepartment.id,
        roleIds,
        ...(service ? {} : { password: "Password123!" }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }
    const readerId = await provision("alert_reader");
    const monitorId = await provision("alert_monitor", [monitors]);
    const reader = await harness.signIn("alert_reader", "Password123!");
    expect(
      (
        await reader.json("/api/me/preferences", "PATCH", {
          locale: "en-US",
          timezone: "America/New_York",
        })
      ).status,
    ).toBe(200);
    const banned = await provision("alert_banned");
    expect((await admin.json(`/api/users/${banned}/status`, "POST", { banned: true })).status).toBe(
      200,
    );
    const archived = await provision("alert_archived");
    expect((await admin.json(`/api/users/${archived}`, "DELETE")).status).toBe(200);
    await provision("alert_bot", [readers], true);
    await provision("alert_other", []);
    const alerts = () =>
      harness.db
        .select()
        .from(schema.sysNotifications)
        .where(eq(schema.sysNotifications.topicKey, "ops.job_failure"));

    const worker = createBackgroundRuntime({
      db: harness.db,
      redis: harness.redis,
      fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
      jobHandlerRegistry: harness.jobsModule.jobHandlerRegistry,
      appUrl: TEST_BASE_URL,
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          sent.push(message);
          return { provider: "smtp", delivered: true, degraded: false };
        },
      },
    });

    try {
      await worker.startWorkers(
        parseWorkerEnv({
          DATABASE_URL: harness.databaseUrl,
          REDIS_URL: harness.redisUri,
        }),
      );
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
      expect(await alerts()).toHaveLength(0);
      expect(sent).toHaveLength(0);
      await waitForCondition(() => observedLocales.length === 3, 20_000);
      await waitForCondition(async () => (await alerts()).length > 0, 5_000);
      const snapshots = await alerts();
      expect(snapshots.map((row) => row.userId).sort()).toEqual(
        [harness.seeded!.superAdminUserId, readerId, monitorId].sort(),
      );
      const readerAlert = snapshots.find((row) => row.userId === readerId)!;
      expect(readerAlert.title).toContain("Scheduled job failed");
      expect(readerAlert.body).toContain("America/New_York");
      expect(readerAlert.body).toContain("3/3");
      expect(readerAlert.body).toContain(REDACTED_VALUE);
      expect(readerAlert.actionUrl).toContain("/monitor/jobs?tab=logs");
      const monitorAlert = snapshots.find((row) => row.userId === monitorId)!;
      expect(monitorAlert.title).toContain("スケジュールジョブ失敗");
      expect(monitorAlert.body).toContain("Asia/Tokyo");
      expect(monitorAlert.body).not.toContain("Attempt #3");
      expect(monitorAlert.actionUrl).toBeNull();
      await waitForCondition(() => sent.length === 3, 5_000);
      expect(observedLocales).toEqual(["zh-CN", "zh-CN", "zh-CN"]);
      expect(sent.find((m) => m.to[0] === "alert_reader@example.test")?.text).toContain(
        "Attempt #3",
      );
      expect(sent.find((m) => m.to[0] === "alert_monitor@example.test")?.text).not.toContain(
        "Attempt #3",
      );
      expect(JSON.stringify([snapshots, sent])).not.toContain("leak_me_987");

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
      await waitForCondition(() => sent.length === 6, 10_000);
      expect(observedLocales.at(-1)).toBe("en-US");
      expect(sent.at(-1)?.subject).toContain("Scheduled job failed");
      expect(sent.at(-1)?.text).toContain("America/New_York");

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
    }
  });
});

const failure = {
  jobId: 12,
  jobName: "Inventory",
  jobGroup: "ops",
  handlerKey: "test.fail",
  triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
  logId: 34,
  attemptsMade: 2,
  maxAttempts: 2,
  failedAt: "2026-12-31T02:00:00.000Z",
  errorMessage: "private details",
  errorStack: "private stack",
} as const;

it("keeps in-app alerts without encrypting outbound copies on a production Worker without a field key", async () => {
  const h = await createApiTestHarness({ seed: true });
  const env = parseWorkerEnv({
    NODE_ENV: "production",
    DATABASE_URL: h.databaseUrl,
    REDIS_URL: h.redisUri,
    APP_URL: TEST_BASE_URL,
    JOB_ALERT_EMAIL_TO: "ops@example.test",
  });
  const sent: string[] = [];
  const worker = createBackgroundRuntime({
    db: h.db,
    redis: h.redis,
    fieldCryptoKeyRing: h.fieldCryptoKeyRing,
    enableOutboundNotifications: Boolean(env.fieldCryptoKeyRing),
    appUrl: env.APP_URL,
    mail: {
      provider: "smtp",
      degraded: false,
      async sendMail(message) {
        sent.push(...message.to);
        return { delivered: true, provider: "smtp", degraded: false };
      },
    },
  });
  try {
    await worker.startWorkers(env, { enableWebhooks: false });
    await worker.domainEventBus.publish("job.failed", failure);
    expect(await h.db.$count(schema.sysNotifications)).toBe(1);
    const d = schema.sysNotificationDeliveries;
    const rows = await h.db
      .select({ status: d.status, payload: d.payloadEncrypted })
      .from(d)
      .where(eq(d.channel, "email"));
    expect(rows).toEqual([
      { status: "skipped_degraded", payload: null },
      { status: "skipped_degraded", payload: null },
    ]);
    expect(sent).toEqual([]);
  } finally {
    await worker.close();
    await h.dispose();
  }
});

it("tracks external-only Scheduled Job alerts without copying a User, leaking an address or creating an inbox item", async () => {
  const sent: MailMessage[] = [];
  const logs: StructuredNotificationLogEntry[] = [];
  const mail = createMailNotificationAdapter(
    {
      provider: "resend",
      from: "noreply@example.test",
      resendApiKey: "fixture",
    },
    {
      logger: (entry) => logs.push(entry),
      createResendClient: () => ({
        emails: {
          async send(message) {
            if (logs.length === 0)
              return { data: null, error: { message: "Rejected " + message.to[0] } };
            sent.push(message);
            return { data: { id: "accepted" }, error: null };
          },
        },
      }),
    },
  );
  const h = await createApiTestHarness({ mail });
  try {
    await h.createUser({
      username: "unprivileged",
      name: "User",
      email: "member@example.test",
      password: "Password123!",
    });
    await h.startWorkers(
      parseWorkerEnv({
        DATABASE_URL: h.databaseUrl,
        REDIS_URL: h.redisUri,
        JOB_ALERT_EMAIL_TO: "ops@example.test, invalid; MEMBER@example.test; ops@example.test",
      }),
    );
    await h.domainEventBus.publish("job.failed", failure);
    const d = schema.sysNotificationDeliveries;
    const [delivery] = await h.db.select().from(d);
    expect(delivery).toMatchObject({
      notificationId: null,
      recipientUserId: null,
      channel: "email",
      topicKey: "ops.job_failure",
      destinationMasked: "o***@example.test",
    });
    await waitForCondition(async () => (await h.db.$count(d, eq(d.status, "delivered"))) === 1);
    expect(await h.db.select().from(d)).toMatchObject([{ attempts: 2, payloadEncrypted: null }]);
    expect(await h.db.$count(schema.sysNotifications)).toBe(0);
    expect(sent).toMatchObject([
      {
        to: ["ops@example.test"],
        subject: expect.stringContaining("最终失败告警"),
        text: expect.stringContaining("Asia/Shanghai"),
      },
    ]);
    expect(JSON.stringify(sent)).not.toMatch(
      /private details|private stack|account\?tab=notifications|monitor\/jobs/,
    );
    expect(logs).toMatchObject([
      { event: "mail.send_failed", to: ["o***@example.test"], subject: REDACTED_VALUE },
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/ops@example.test|member@example.test|Inventory/);
  } finally {
    await h.dispose();
  }
});

it("keeps external copies independent from global and per-topic User channel switches", async () => {
  const sent: string[] = [];
  const h = await createApiTestHarness({
    seed: true,
    mail: {
      provider: "smtp",
      degraded: false,
      async sendMail(message) {
        sent.push(...message.to);
        return { delivered: true, provider: "smtp", degraded: false };
      },
    },
  });
  try {
    const admin = await h.signIn("admin", "Admin123!");
    const path = "/api/me/notification-preferences";
    const update = await admin.json(path, "PATCH", {
      channelOverrides: { email: false },
      topicOverrides: { "ops.job_failure": { email: true, in_app: false } },
    });
    expect(update.status).toBe(200);
    await h.startWorkers(
      parseWorkerEnv({
        DATABASE_URL: h.databaseUrl,
        REDIS_URL: h.redisUri,
        JOB_ALERT_EMAIL_TO: "ops@example.test, ADMIN@example.com",
      }),
    );
    await h.domainEventBus.publish("job.failed", failure);
    const d = schema.sysNotificationDeliveries;
    await waitForCondition(async () => (await h.db.$count(d, eq(d.status, "delivered"))) === 1);
    expect(sent).toEqual(["ops@example.test"]);
    expect(await h.db.$count(schema.sysNotifications)).toBe(0);
    const rows = await h.db
      .select({ channel: d.channel, status: d.status })
      .from(d)
      .where(eq(d.recipientUserId, h.seeded!.superAdminUserId))
      .orderBy(d.channel);
    expect(rows).toEqual([
      { channel: "email", status: "skipped_preference" },
      { channel: "in_app", status: "skipped_preference" },
    ]);
  } finally {
    await h.dispose();
  }
});
