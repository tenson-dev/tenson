import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";

import { fakeText } from "@workspace/agent/testing";
import { createDb, createDbPool, schema } from "@workspace/db";
import { REALTIME_EVENT_TYPES } from "@workspace/shared";
import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBackgroundRuntime } from "../../../src/lib/background-runtime";
import { createQueueRegistry } from "../../../src/lib/bullmq";
import { createAgentAudit } from "../../../src/modules/agent/audit";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentTurn } from "../../support/agent-turn";
import { uploadAttachment } from "../../support/file-upload";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";
import { SseStreamReader } from "../../support/sse";

async function allocateFreePort(): Promise<number> {
  await using server = createServer();
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
}

function buildChildEnv(
  harness: ApiTestHarness,
  port: number,
  rustfs: RustFsTestContainer,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "development",
    LOG_LEVEL: "info",
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    APP_URL: `http://127.0.0.1:${port}`,
    AUTH_SECRET: "test_secret_at_least_32_characters_long_001",
    DATABASE_URL: harness.databaseUrl,
    REDIS_URL: harness.redisUri,
    FIELD_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    S3_ENDPOINT: rustfs.config.endpoint,
    S3_REGION: rustfs.config.region,
    S3_BUCKET: rustfs.config.bucket,
    S3_ACCESS_KEY: rustfs.config.accessKey,
    S3_SECRET_KEY: rustfs.config.secretKey,
    S3_FORCE_PATH_STYLE: "true",
    CAPTCHA_PROVIDER: "none",
    SHUTDOWN_DRAIN_DELAY_MS: "500",
    SHUTDOWN_TIMEOUT_MS: "15000",
    ...extra,
  };
}

function extractCookies(response: Response): string {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  const raw =
    typeof getSetCookie === "function"
      ? getSetCookie.call(response.headers)
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie")!]
        : [];
  return raw
    .map((header) => header.split(";")[0]?.trim())
    .filter((entry): entry is string => Boolean(entry))
    .join("; ");
}

async function signInOverHttp(
  baseUrl: string,
  username: string,
  password: string,
  origin = baseUrl,
): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/sign-in`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
    },
    body: JSON.stringify({ username, password }),
  });
  expect(response.status).toBe(200);
  const cookie = extractCookies(response);
  expect(cookie.length).toBeGreaterThan(0);
  return cookie;
}

async function waitForExit(
  child: ChildProcess,
  timeoutMs = 20_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Child process did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolveExit({ code, signal });
    });
  });
}

describe("Spec 09-03 — Real-process SIGTERM graceful shutdown & draining probe", () => {
  let harness: ApiTestHarness;
  let rustfs: RustFsTestContainer;
  const remote = fakeText();

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({ seed: true, agent: { adapter: remote, sampleRate: 0 } });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  it("switches /readyz to 503 draining, notifies & closes SSE, drains in-flight BullMQ job, and exits with code 0 on SIGTERM", async () => {
    const port = await allocateFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const apiDir = resolve(import.meta.dirname, "../../..");
    const childEntry = resolve(apiDir, "tests/support/shutdown-child.ts");

    // Keep the API in the process receiving SIGTERM and any test cleanup signal.
    const child = spawn(process.execPath, ["--import", "tsx", childEntry], {
      cwd: apiDir,
      env: buildChildEnv(harness, port, rustfs, {
        AI_ENABLED: "true",
        AI_API_KEY: "test-only",
        AI_EVAL_SAMPLE_RATE: "0",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const sseAbort = new AbortController();
    const release = Promise.withResolvers<void>();
    const queues = createQueueRegistry();
    const audit = createAgentAudit(harness.db, harness.redis, queues);
    const interruptId = crypto.randomUUID();

    try {
      await waitForCondition(async () => {
        if (child.exitCode !== null) {
          throw new Error(`Child exited early (${child.exitCode}): ${stderr}\n${stdout}`);
        }
        return stdout.includes(`__SHUTDOWN_TEST_READY__:${port}`);
      }, 25_000);

      // 1. Healthy before SIGTERM
      const initialHealthRes = await fetch(`${baseUrl}/readyz`);
      expect(initialHealthRes.status).toBe(200);
      const initialHealth = (await initialHealthRes.json()) as { status: string };
      expect(initialHealth.status).toBe("ok");

      // 2. Authenticate as Super Admin & open real SSE stream
      const cookie = await signInOverHttp(baseUrl, "admin", "Admin123!");
      const sseRes = await fetch(`${baseUrl}/api/events/stream`, {
        headers: { cookie },
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.body).not.toBeNull();
      const sseReader = new SseStreamReader(sseRes.body!);
      const connected = await sseReader.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED, 5_000);
      expect(connected.type).toBe(REALTIME_EVENT_TYPES.CONNECTED);

      // A local producer finishing must not be what releases the GET reader: tail a different replica.
      const chat = "/api/agents/copilot/chat";
      const turn = (id: string) => agentTurn(id, id);
      remote.setResponses([
        async () => {
          await release.promise;
          return { text: "remote completed" };
        },
      ]);
      const admin = await harness.signIn("admin", "Admin123!");
      const producer = await admin.json(chat, "POST", turn("remote"));
      const local = await fetch(baseUrl + chat, {
        method: "POST",
        headers: {
          cookie,
          origin: baseUrl,
          "content-type": "application/json",
          "X-Agent-Delivery": "durable",
        },
        body: JSON.stringify(turn("local")),
      });
      const resume = await fetch(`${baseUrl}${chat}?runId=remote&offset=-1`, {
        headers: { cookie },
      });
      const readers = [local, resume].map((response) => {
        expect(response.status).toBe(200);
        return response.body!.getReader();
      });
      for (const reader of readers) {
        expect(new TextDecoder().decode((await reader.read()).value)).toContain("run.accepted");
      }

      // 3. Create & trigger a slow BullMQ Scheduled Job
      const createJobRes = await fetch(`${baseUrl}/api/monitor/jobs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin: baseUrl,
        },
        body: JSON.stringify({
          name: "优雅停机验证任务",
          jobGroup: "DEFAULT",
          handlerKey: "test.slow-shutdown-job",
          cronExpression: "0 0 1 1 *",
          payload: { delayMs: 800 },
          status: "paused",
        }),
      });
      expect(createJobRes.status).toBe(201);
      const createdJob = (await createJobRes.json()) as { id: number };

      const runRes = await fetch(`${baseUrl}/api/monitor/jobs/${createdJob.id}/run`, {
        method: "POST",
        headers: { cookie, origin: baseUrl },
      });
      expect(runRes.status).toBe(202);

      // Wait until the BullMQ worker actually starts executing the job
      await waitForCondition(() => stdout.includes("__SHUTDOWN_TEST_JOB_STARTED__"), 10_000);

      // Hold the child's Audit Log insert across SIGTERM so it cannot finish before the drain.
      await harness.db.transaction(async (tx) => {
        await tx.execute(sql`LOCK TABLE ${schema.sysAuditLogs} IN SHARE MODE`);
        await audit.record({
          interruptId,
          userId: harness.seeded!.superAdminUserId,
          action: "system:user:status",
          statusCode: 200,
          durationMs: 12,
          payload: { after: { banned: true } },
        });

        await waitForCondition(async () => {
          const { rows } = await tx.execute(sql`SELECT 1 FROM pg_locks
          WHERE relation = 'sys_audit_logs'::regclass AND mode = 'RowExclusiveLock' AND NOT granted`);
          return rows.length > 0;
        }, 5000);

        // 4. Send real SIGTERM while SSE is connected and BullMQ job is mid-execution
        child.kill("SIGTERM");

        // 5. During the draining window, /readyz returns 503 + status: "draining"
        let observedDraining = false;
        await waitForCondition(async () => {
          try {
            const res = await fetch(`${baseUrl}/readyz`);
            if (res.status === 503) {
              const body = (await res.json()) as { status: string };
              if (body.status === "draining") {
                observedDraining = true;
                return true;
              }
            }
          } catch {
            // Listener may close right after draining window
          }
          return false;
        }, 3_000);
        expect(observedDraining).toBe(true);

        // 6. Active SSE stream receives server.shutdown and then terminates cleanly
        const shutdownEvent = await sseReader.nextRealtimeEvent(
          REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
          5_000,
        );
        expect(shutdownEvent.type).toBe(REALTIME_EVENT_TYPES.SERVER_SHUTDOWN);
        if (shutdownEvent.type === REALTIME_EVENT_TYPES.SERVER_SHUTDOWN) {
          expect(shutdownEvent.payload.reason).toBe("draining");
        }

        // Keep the audit worker draining until the evaluation worker picks up the aborted run.
        await waitForCondition(
          () =>
            stdout.includes("__PROVIDER_ABORTED__") &&
            stdout
              .split("\n")
              .some(
                (line) => line.includes('"runId":"local"') && line.includes('"runtime_guard_pass"'),
              ),
          5_000,
        );
        expect(child.exitCode).toBeNull();
      });

      // Both sockets must reach EOF before the 10s forced HTTP close, not reset by the watchdog.
      const exit = await waitForExit(child, 8_000);
      expect(exit.code, stderr).toBe(0);
      for (const reader of readers) {
        while (!(await reader.read()).done) {
          /* consume final frames */
        }
      }
      release.resolve();
      expect(await producer.text()).toContain("RUN_FINISHED");

      // 8. Verify in-flight BullMQ job finished and persisted its success log in PostgreSQL
      const verifyPool = createDbPool(harness.databaseUrl, { max: 1 });
      try {
        const verifyDb = createDb(verifyPool);
        const [run] = await verifyDb
          .select()
          .from(schema.agentRuns)
          .where(eq(schema.agentRuns.runId, "local"));
        expect(run?.status).toBe("aborted");
        const usage = await verifyDb
          .select()
          .from(schema.usageEvents)
          .where(eq(schema.usageEvents.metricCode, "ai.requests"));
        expect(usage).toContainEqual(
          expect.objectContaining({ agentId: "copilot", traceId: run!.traceId }),
        );
        const auditLogs = await verifyDb
          .select()
          .from(schema.sysAuditLogs)
          .where(eq(schema.sysAuditLogs.interruptId, interruptId));
        expect(auditLogs).toMatchObject([{ actorType: "agent", statusCode: 200 }]);
        const logs = await verifyDb
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, createdJob.id))
          .orderBy(desc(schema.sysJobLogs.id));
        expect(logs.length).toBeGreaterThanOrEqual(1);
        expect(logs[0]?.status).toBe("success");
        expect(logs[0]?.resultSummary).toContain("completed-during-shutdown");
      } finally {
        await verifyPool.end();
      }
    } finally {
      release.resolve();
      await queues.closeAll();
      sseAbort.abort();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  }, 60_000);

  it("credits a File cleaned during Scheduled Job drain and closes all runtime Redis connections", async ({
    onTestFinished,
  }) => {
    const app = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
    });
    onTestFinished(() => app.dispose());
    const admin = await app.signIn("admin", "Admin123!");
    const quota = await admin.json("/api/metering/quotas", "POST", {
      scopeType: "global",
      scopeId: "*",
      metricCode: "storage.bytes",
      period: "month",
      limit: 5,
    });
    expect(quota.status).toBe(201);
    const fileId = await uploadAttachment(admin, "12345", "drain.txt", { bizType: "standalone" });
    expect((await admin.json(`/api/files/${fileId}`, "DELETE")).status).toBe(202);
    const [cleanup] = await app.db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, "cleanup-expired-exports"));
    const clients = async () =>
      String(await app.redis.client("LIST"))
        .split("\n")
        .filter((line) => line.includes(` db=${app.redis.options.db} `)).length;
    const baseline = await clients();
    const storage = createS3ObjectStorageClient(rustfs.config);
    let deleting = false;
    const finish = Promise.withResolvers<void>();
    const runtime = createBackgroundRuntime({
      db: app.db,
      redis: app.redis,
      fieldCryptoKeyRing: app.fieldCryptoKeyRing,
      objectStorage: {
        ...storage,
        async deleteObjects(...args) {
          deleting = true;
          await finish.promise;
          return storage.deleteObjects(...args);
        },
      },
    });
    try {
      const { worker, waitUntilReady } = runtime.jobsModule.startWorker();
      await waitUntilReady();
      await runtime.jobsModule.service.triggerManualRun(cleanup!.id, "en-US");
      await expect.poll(() => deleting, { timeout: 5000 }).toBe(true);
      worker.once("closing", () => finish.resolve());
      await runtime.close();
      await expect.poll(clients).toBe(baseline);
      // A different replica can ingest the final credit after the producer has exited.
      await app.metering!.startWorker().waitUntilReady();
      await expect
        .poll(() =>
          app.db
            .select()
            .from(schema.usageEvents)
            .where(eq(schema.usageEvents.idempotencyKey, `storage:${fileId}:clean`)),
        )
        .toMatchObject([{ quantity: -5n }]);
    } finally {
      finish.resolve();
      await runtime.close();
    }
  });

  it("cleanly drains and exits with code 0 when running the production apps/api/src/index.ts entrypoint", async () => {
    const port = await allocateFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const apiDir = resolve(import.meta.dirname, "../../..");
    const realEntry = resolve(apiDir, "src/index.ts");
    const additionalOrigin = "https://admin.example.com";

    const child = spawn(process.execPath, ["--import", "tsx", realEntry], {
      cwd: apiDir,
      env: buildChildEnv(harness, port, rustfs, {
        TRUSTED_ORIGINS: `${additionalOrigin}/`,
        CORS_ALLOWED_ORIGINS: additionalOrigin,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const sseAbort = new AbortController();

    try {
      await waitForCondition(async () => {
        if (child.exitCode !== null) {
          throw new Error(`apps/api/src/index.ts exited early (${child.exitCode}): ${stderr}`);
        }
        try {
          const res = await fetch(`${baseUrl}/readyz`);
          return res.status === 200;
        } catch {
          return false;
        }
      }, 25_000);

      const preflight = await fetch(`${baseUrl}/api/auth/sign-in`, {
        method: "OPTIONS",
        headers: { origin: additionalOrigin, "access-control-request-method": "POST" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(additionalOrigin);
      expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");
      const cookie = await signInOverHttp(baseUrl, "admin", "Admin123!", additionalOrigin);
      const sseRes = await fetch(`${baseUrl}/api/events/stream`, {
        headers: { cookie },
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.body).not.toBeNull();
      const sseReader = new SseStreamReader(sseRes.body!);
      await sseReader.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED, 5_000);

      child.kill("SIGTERM");

      let sawDraining = false;
      await waitForCondition(async () => {
        try {
          const res = await fetch(`${baseUrl}/readyz`);
          if (res.status === 503) {
            const body = (await res.json()) as { status: string };
            if (body.status === "draining") {
              sawDraining = true;
              return true;
            }
          }
        } catch {
          return false;
        }
        return false;
      }, 3_000);
      expect(sawDraining).toBe(true);

      const shutdownEvent = await sseReader.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
        5_000,
      );
      expect(shutdownEvent.type).toBe(REALTIME_EVENT_TYPES.SERVER_SHUTDOWN);

      const exit = await waitForExit(child, 15_000);
      expect(exit.code).toBe(0);
    } finally {
      sseAbort.abort();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  }, 60_000);
});
