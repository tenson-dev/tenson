import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { QUEUE_NAMES } from "../../../src/lib/infra/bullmq";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  TEST_SECRET,
} from "../../support/harness";

const TOKEN = "isolated_prometheus_fixture_000000000001";

describe("Prometheus scrape over the API boundary", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("requires a scrape credential and reports request, pool, cache, queue and SSE measurements", async () => {
    const deps = {
      pool: harness.pool,
      redis: harness.redis,
      authSecret: TEST_SECRET,
      appUrl: TEST_BASE_URL,
      metrics: { token: TOKEN },
    };
    const api = createAppWithRuntime(deps);
    const otherApi = createAppWithRuntime(deps);

    try {
      const admin = await harness.signIn("admin", "Admin123!");
      const adminSession = createTestSession(api.app, [admin.cookie]);
      const queue = harness.jobsModule.scheduledJobsQueue.getQueue();
      await queue.add(
        "metrics-fixture",
        {
          jobId: 1,
          jobName: "Metrics fixture",
          handlerKey: "metrics-fixture",
          payload: null,
          triggerType: "MANUAL",
          timeoutMs: null,
        },
        { delay: 60_000 },
      );

      expect((await harness.app.request("/metrics")).status).toBe(404);
      for (const authorization of [undefined, "Bearer bogus"]) {
        const headers = new Headers(admin.headers);
        if (authorization) headers.set("authorization", authorization);
        const unauthorized = await api.app.request("/metrics", { headers });
        expect(unauthorized.status).toBe(401);
        expect(unauthorized.headers.get("www-authenticate")).toContain("Bearer");
        expect(await unauthorized.text()).toBe("");
      }

      expect((await api.app.request("/livez")).status).toBe(200);
      expect((await api.app.request("/missing-metrics-fixture-9876")).status).toBe(404);
      const stream = await adminSession.openSseStream();
      try {
        const scrape = () =>
          api.app.request("/metrics", { headers: { authorization: `Bearer ${TOKEN}` } });
        const res = await scrape();
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("version=0.0.4");
        await expect
          .poll(
            async () => {
              const body = await (await scrape()).text();
              return body.match(
                new RegExp(
                  `^bullmq_jobs\\{[^\\n]*queue="${QUEUE_NAMES.SCHEDULED_JOBS}"[^\\n]*state="delayed"[^\\n]*\\} (\\d+)`,
                  "mu",
                ),
              )?.[1];
            },
            { timeout: 5_000 },
          )
          .toBe("1");

        const body = await (await scrape()).text();
        expect(body).toContain("http_server_request_duration_bucket");
        expect(body).toMatch(/http_server_requests_total\{[^\n]*status="404"[^\n]*\} 1/u);
        expect(body).not.toContain("/missing-metrics-fixture-9876");
        expect(body).toMatch(/^db_pool_active\b/mu);
        expect(body).toMatch(/^db_pool_waiting\b/mu);
        expect(body).toMatch(/^redis_cache_lookups_total\{[^\n]*result="hit"/mu);
        expect(body).toMatch(/^bullmq_jobs\{[^\n]*state="failed"/mu);
        expect(body).toMatch(/^sse_connections_active(?:\{[^\n]*\})? 1$/mu);
        const other = await otherApi.app.request("/metrics", {
          headers: { authorization: `Bearer ${TOKEN}` },
        });
        const targetId = /target_info\{[^\n]*service_instance_id="([a-f\d-]{36})"/u;
        const firstId = body.match(targetId)?.[1];
        const otherId = (await other.text()).match(targetId)?.[1];
        expect(firstId).toBeDefined();
        expect(otherId).toBeDefined();
        expect(firstId).not.toBe(otherId);
      } finally {
        await stream.close();
      }
    } finally {
      await Promise.all([api.close(), otherApi.close()]);
    }
  });
});
