import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { schema } from "@tenson/db";
import { JOB_LOG_STATUSES } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { startApiProcess, startWorkerProcess } from "../../../src/lib/runtime/process-host";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_BASE_URL,
  TEST_FIELD_ENCRYPTION_KEY,
  TEST_SECRET,
  waitForCondition,
} from "../../support/harness";

async function allocateFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function buildBaseEnv(harness: ApiTestHarness, overrides: Record<string, string> = {}) {
  return {
    NODE_ENV: "test",
    DATABASE_URL: harness.databaseUrl,
    REDIS_URL: harness.redisUri,
    AUTH_SECRET: TEST_SECRET,
    APP_URL: TEST_BASE_URL,
    API_HOST: "127.0.0.1",
    API_PORT: "0",
    FIELD_ENCRYPTION_KEY: TEST_FIELD_ENCRYPTION_KEY,
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_REGION: "us-east-1",
    S3_BUCKET: "test-bucket",
    S3_ACCESS_KEY: "test-access",
    S3_SECRET_KEY: "test-secret",
    CAPTCHA_PROVIDER: "none",
    MAIL_PROVIDER: "none",
    SHUTDOWN_DRAIN_DELAY_MS: "0",
    SHUTDOWN_TIMEOUT_MS: "5000",
    ...overrides,
  };
}

describe("ENABLE_EMBEDDED_WORKERS isolation", () => {
  let harness: ApiTestHarness;

  afterEach(async () => {
    await harness?.dispose();
  });

  it("enqueues jobs without executing them inside API when ENABLE_EMBEDDED_WORKERS=false, then consumes them via standalone Worker", async () => {
    harness = await createApiTestHarness({ seed: true });
    const signalTarget = { on: () => signalTarget, off: () => signalTarget } as unknown as Pick<
      NodeJS.Process,
      "on" | "off"
    >;

    const apiPort = await allocateFreePort();
    let apiUrl = "";
    const apiProcess = await startApiProcess({
      rawEnv: buildBaseEnv(harness, {
        API_PORT: String(apiPort),
        ENABLE_EMBEDDED_WORKERS: "false",
      }),
      signalTarget,
      exit: () => undefined,
      onReady: ({ url }) => {
        apiUrl = url;
      },
    });

    try {
      await waitForCondition(async () => apiUrl.length > 0, 5_000);

      // Sign in via real HTTP API node running with ENABLE_EMBEDDED_WORKERS=false.
      const signInRes = await fetch(`${apiUrl}/api/auth/sign-in`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_BASE_URL,
        },
        body: JSON.stringify({ username: "admin", password: "Admin123!" }),
      });
      expect(signInRes.status).toBe(200);
      const cookie = signInRes.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");

      // Create and manually trigger a Scheduled Job via the API node.
      const createRes = await fetch(`${apiUrl}/api/monitor/jobs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_BASE_URL,
          cookie,
        },
        body: JSON.stringify({
          name: "isolated-worker-health-check",
          jobGroup: "ops",
          handlerKey: "system.health-check",
          cronExpression: "0 0 1 1 *",
          payload: { includeDatabase: true, includeRedis: true },
          status: "paused",
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: number };

      const runRes = await fetch(`${apiUrl}/api/monitor/jobs/${created.id}/run`, {
        method: "POST",
        headers: { origin: TEST_BASE_URL, cookie },
      });
      expect(runRes.status).toBe(202);

      // Wait briefly and prove the HTTP API process did NOT execute the job locally.
      await delay(400);
      const logsWhileApiOnly = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.jobId, created.id));
      expect(logsWhileApiOnly).toHaveLength(0);

      // Start a standalone Worker process against the same DB/Redis and verify it executes the queued job.
      const workerProcess = await startWorkerProcess({
        rawEnv: buildBaseEnv(harness),
        signalTarget,
        exit: () => undefined,
      });

      try {
        await waitForCondition(async () => {
          const logs = await harness.db
            .select({ status: schema.sysJobLogs.status })
            .from(schema.sysJobLogs)
            .where(eq(schema.sysJobLogs.jobId, created.id));
          return logs.some((row) => row.status === JOB_LOG_STATUSES.SUCCESS);
        }, 10_000);
      } finally {
        await workerProcess.shutdown();
        workerProcess.uninstall();
      }
    } finally {
      await apiProcess.shutdown();
      apiProcess.uninstall();
    }
  }, 30_000);
});
