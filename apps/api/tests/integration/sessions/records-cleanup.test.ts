import { createHash } from "node:crypto";

import { schema, seedRbacCore } from "@workspace/db";
import { JOB_LOG_STATUSES, SCHEDULED_JOB_STATUSES } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { desc, eq, inArray } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BUILTIN_JOB_HANDLER_KEYS } from "../../../src/modules/jobs/registry";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

const HANDLER_KEY = BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_AUTH_RECORDS;
const HOUR_MS = 3_600_000;

const tokenHash = (id: string) => createHash("sha256").update(id).digest("hex");

describe("Expired authentication records Scheduled Job", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let cleanupJob: schema.ScheduledJobRow;
  let operatorId: string;

  const findCleanupJobs = () =>
    harness.db.select().from(schema.sysJobs).where(eq(schema.sysJobs.handlerKey, HANDLER_KEY));

  beforeEach(async () => {
    harness = await createApiTestHarness({ seed: true });
    admin = await harness.signIn("admin", "Admin123!");
    operatorId = harness.seeded!.superAdminUserId;
    const [seededJob] = await findCleanupJobs();
    expect(seededJob).toBeDefined();
    cleanupJob = seededJob!;
  });

  afterEach(async () => {
    await harness?.dispose();
  });

  async function updateJob(input: Record<string, unknown>) {
    const response = await admin.json(`/api/monitor/jobs/${cleanupJob.id}`, "PATCH", {
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      ...input,
    });
    expect(response.status).toBe(200);
  }

  async function runCleanup(locale: Locale = "zh-CN") {
    const response = await admin.json(`/api/monitor/jobs/${cleanupJob.id}/run`, "POST", undefined, {
      "accept-language": locale,
    });
    expect(response.status).toBe(202);
    const { bullJobId } = (await response.json()) as { bullJobId: string };
    const queue = harness.jobsModule.scheduledJobsQueue.getQueue();
    await waitForCondition(async () => {
      const state = await (await queue.getJob(bullJobId))?.getState();
      return state === "completed" || state === "failed";
    }, 15_000);

    const [log] = await harness.db
      .select()
      .from(schema.sysJobLogs)
      .where(eq(schema.sysJobLogs.jobId, cleanupJob.id))
      .orderBy(desc(schema.sysJobLogs.id))
      .limit(1);
    expect(log).toBeDefined();
    return log!;
  }

  function session(
    id: string,
    expiresAt: Date,
    impersonation?: { userId: string; parentId: string },
  ): typeof schema.sysSessions.$inferInsert {
    return {
      id,
      tokenHash: tokenHash(id),
      expiresAt,
      userId: impersonation?.userId ?? operatorId,
      impersonatedBy: impersonation ? operatorId : null,
      impersonatorSessionId: impersonation?.parentId ?? null,
    };
  }

  function passwordResetToken(
    id: string,
    expiresAt: Date,
  ): typeof schema.sysPasswordResetTokens.$inferInsert {
    return { id, tokenHash: tokenHash(id), expiresAt, userId: operatorId };
  }

  it("registers a strict payload and preserves the edited daily UTC Scheduled Job on reseed", async () => {
    expect(await findCleanupJobs()).toEqual([cleanupJob]);
    expect(cleanupJob).toMatchObject({
      builtinKey: HANDLER_KEY,
      cronExpression: "0 2 * * *",
      payload: { dryRun: false },
      status: SCHEDULED_JOB_STATUSES.ENABLED,
    });
    const registry = harness.jobsModule.jobHandlerRegistry;
    expect(registry.validatePayload(HANDLER_KEY, null)).toEqual({ dryRun: false });
    for (const invalid of [{ batchSize: 0 }, { maxDeletePerTable: 0 }, { unknown: true }]) {
      expect(() => registry.validatePayload(HANDLER_KEY, invalid)).toThrow();
    }

    await harness.jobsModule.reconcileSchedulers();
    const queue = harness.jobsModule.scheduledJobsQueue;
    expect(await queue.getQueue().getJobSchedulers()).toEqual(
      expect.arrayContaining([expect.objectContaining({ pattern: "0 2 * * *", tz: "UTC" })]),
    );
    const editedPayload = { dryRun: true, batchSize: 2, maxDeletePerTable: 5 };
    await updateJob({ cronExpression: "0 6 * * *", payload: editedPayload });
    await seedRbacCore(harness.db);
    await seedRbacCore(harness.db);

    expect(await findCleanupJobs()).toEqual([
      expect.objectContaining({
        id: cleanupJob.id,
        cronExpression: "0 6 * * *",
        payload: editedPayload,
        status: SCHEDULED_JOB_STATUSES.PAUSED,
      }),
    ]);
  });

  it("previews and deletes by table limit while keeping a live Impersonation Session", async () => {
    const { db } = harness;
    const now = Date.now();
    const expiresAt = (hours: number) => new Date(now + hours * HOUR_MS);
    const target = await harness.createUser({
      username: "cleanup-target",
      email: "cleanup-target@example.com",
      name: "Cleanup target",
      password: "Fixture123!",
    });
    const fixtureSessions = [
      session("old-first", expiresAt(-8)),
      session("old-second", expiresAt(-7)),
      session("deferred-parent", expiresAt(-6)),
      session("expired-parent", expiresAt(-5)),
      session("expired-child", expiresAt(-3), {
        userId: target.id,
        parentId: "expired-parent",
      }),
      session("live-child", expiresAt(1), { userId: target.id, parentId: "deferred-parent" }),
      session("live-session", expiresAt(2)),
    ];
    const fixtureTokens = [
      passwordResetToken("reset-old-first", expiresAt(-8)),
      passwordResetToken("reset-old-second", expiresAt(-7)),
      passwordResetToken("reset-old-third", expiresAt(-6)),
      passwordResetToken("reset-live", expiresAt(1)),
    ];
    await db.insert(schema.sysSessions).values(fixtureSessions);
    await db.insert(schema.sysPasswordResetTokens).values(fixtureTokens);
    const sessionIds = async () =>
      (
        await db
          .select({ id: schema.sysSessions.id })
          .from(schema.sysSessions)
          .where(
            inArray(
              schema.sysSessions.id,
              fixtureSessions.map(({ id }) => id),
            ),
          )
          .orderBy(schema.sysSessions.id)
      ).map(({ id }) => id);
    const resetTokenIds = async () =>
      (
        await db
          .select({ id: schema.sysPasswordResetTokens.id })
          .from(schema.sysPasswordResetTokens)
          .orderBy(schema.sysPasswordResetTokens.id)
      ).map(({ id }) => id);

    await updateJob({ payload: { dryRun: true, batchSize: 1, maxDeletePerTable: 2 } });
    await harness.jobsModule.startWorker().waitUntilReady();
    const preview = await runCleanup();
    expect(preview.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(preview.resultSummary).toContain("[dryRun]");
    expect(preview.resultSummary).toContain("会话：待清理 4 条");
    expect(preview.resultSummary).toContain("密码重置令牌：待清理 3 条");
    expect(await sessionIds()).toHaveLength(7);
    expect(await resetTokenIds()).toHaveLength(4);

    await updateJob({ payload: { batchSize: 1, maxDeletePerTable: 2 } });
    const limited = await runCleanup();
    expect(limited.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(limited.resultSummary).toContain("会话：删除 2 条");
    expect(limited.resultSummary).toContain("密码重置令牌：删除 2 条");
    expect(await sessionIds()).toEqual([
      "deferred-parent",
      "expired-child",
      "expired-parent",
      "live-child",
      "live-session",
    ]);
    expect(await resetTokenIds()).toEqual(["reset-live", "reset-old-third"]);

    await updateJob({ payload: {} });
    const remaining = await runCleanup();
    expect(remaining.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(remaining.resultSummary).toContain("会话：删除 2 条");
    expect(remaining.resultSummary).toContain("密码重置令牌：删除 1 条");
    expect(await sessionIds()).toEqual(["deferred-parent", "live-child", "live-session"]);
    expect(await resetTokenIds()).toEqual(["reset-live"]);

    await db
      .update(schema.sysSessions)
      .set({ expiresAt: expiresAt(-1) })
      .where(eq(schema.sysSessions.id, "live-child"));
    const retired = await runCleanup();
    expect(retired.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(retired.resultSummary).toContain("会话：删除 2 条");
    expect(await sessionIds()).toEqual(["live-session"]);
  });

  it("uses the same 720-hour Session cutoff in authentication, online monitoring and cleanup", async () => {
    await harness.createUser({
      username: "absolute-session-expiry",
      email: "absolute-session-expiry@example.com",
      name: "Expired Session",
      password: "Fixture123!",
    });
    const browser = await harness.signIn("absolute-session-expiry", "Fixture123!");
    const { sessionId } = (await (await browser.request("/api/me")).json()) as {
      sessionId: string;
    };
    await harness.db
      .update(schema.sysSessions)
      .set({
        createdAt: new Date(Date.now() - 721 * HOUR_MS),
        expiresAt: new Date(Date.now() + HOUR_MS),
      })
      .where(eq(schema.sysSessions.id, sessionId));

    expect((await browser.request("/api/me")).status).toBe(401);
    const list = await admin.request("/api/monitor/online?keyword=absolute-session-expiry");
    expect(await list.json()).toMatchObject({ items: [], total: 0 });
    expect((await admin.json(`/api/monitor/online/sessions/${sessionId}`, "DELETE")).status).toBe(
      404,
    );
    await harness.jobsModule.startWorker().waitUntilReady();
    expect((await runCleanup()).status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(await harness.db.$count(schema.sysSessions, eq(schema.sysSessions.id, sessionId))).toBe(
      0,
    );
  });

  it("reports confirmed Job Log progress on timeout and stops before the next batch", async () => {
    const { db, pool } = harness;
    const now = Date.now();
    await db.insert(schema.sysSessions).values(session("expired-session", new Date(now - HOUR_MS)));
    await db
      .insert(schema.sysPasswordResetTokens)
      .values([
        passwordResetToken("blocked-reset-token", new Date(now - 2 * HOUR_MS)),
        passwordResetToken("next-reset-token", new Date(now - HOUR_MS)),
      ]);
    await pool.query(`
      CREATE FUNCTION block_password_reset_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(716);
        RETURN OLD;
      END;
      $$;
      CREATE TRIGGER block_password_reset_delete BEFORE DELETE ON sys_password_reset_tokens
      FOR EACH ROW WHEN (OLD.id = 'blocked-reset-token')
      EXECUTE FUNCTION block_password_reset_cleanup();
    `);

    const settled = Promise.withResolvers<void>();
    const registry = harness.jobsModule.jobHandlerRegistry;
    const get = registry.get;
    registry.get = (key) => {
      const handler = get(key);
      if (!handler || key !== HANDLER_KEY) return handler;
      return {
        ...handler,
        async execute(payload, context) {
          try {
            return await handler.execute(payload, context);
          } finally {
            settled.resolve();
          }
        },
      };
    };

    await updateJob({ payload: { batchSize: 1 }, retryAttempts: 1, timeoutMs: 3_000 });
    const lock = await pool.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT pg_advisory_xact_lock(716)");
      await harness.jobsModule.startWorker().waitUntilReady();

      const timedOut = await runCleanup("en-US");
      expect(timedOut.status).toBe(JOB_LOG_STATUSES.FAILED);
      expect(timedOut.resultSummary).toContain("Scheduled Job timed out");
      expect(timedOut.resultSummary).toContain("Progress confirmed before timeout");
      expect(timedOut.resultSummary).toContain("Sessions deleted: 1");
      expect(timedOut.resultSummary).toContain("Password reset tokens deleted: 0");
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    await settled.promise;

    expect(
      await db.select({ id: schema.sysPasswordResetTokens.id }).from(schema.sysPasswordResetTokens),
    ).toEqual([{ id: "next-reset-token" }]);
  });
});
