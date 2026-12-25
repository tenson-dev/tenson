import { schema } from "@tenson/db";
import { DATA_SCOPES, ERROR_CODES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_BASE_URL,
  TEST_SECRET,
} from "../../support/harness";

describe("Spec 05-04 — Security Headers, Redis Tiered Rate Limiting & Atomic Idempotency-Key", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      rateLimit: {
        enabled: true,
        general: { windowMs: 60_000, max: 30 },
        mutation: { windowMs: 60_000, max: 20 },
        sensitive: { windowMs: 60_000, max: 2 },
      },
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("disallows crawling every path in robots.txt", async () => {
    const robots = await harness.app.request("/robots.txt");
    expect(robots.status).toBe(200);
    expect(robots.headers.get("content-type")).toContain("text/plain");
    expect((await robots.text()).trim()).toBe("User-agent: *\nDisallow: /");
  });

  it.each([false, true])(
    "blocks indexing of production API and documentation with OPENAPI_PUBLIC=%s",
    async (openapiPublic) => {
      const { app, close } = createAppWithRuntime({
        pool: harness.pool,
        redis: harness.redis,
        authSecret: TEST_SECRET,
        appUrl: TEST_BASE_URL,
        production: true,
        openapiPublic,
      });
      try {
        const api = await app.request("/api/auth-config");
        expect(api.status).toBe(200);
        expect(api.headers.get("x-robots-tag")).toBe("noindex, nofollow");
        for (const path of ["/doc", "/reference"]) {
          const docs = await app.request(path);
          expect(docs.status, path).toBe(openapiPublic ? 200 : 401);
          expect(docs.headers.get("x-robots-tag"), path).toBe("noindex, nofollow");
        }
      } finally {
        await close();
      }
    },
  );

  it("emits strict security headers on API endpoints and Scalar-compatible CSP on /reference", async () => {
    const healthRes = await harness.app.request("/livez");
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("x-frame-options")).toBe("DENY");
    expect(healthRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    const apiCsp = healthRes.headers.get("content-security-policy") ?? "";
    expect(apiCsp).toContain("default-src 'self'");
    expect(apiCsp).toContain("frame-ancestors 'none'");
    expect(apiCsp).not.toContain("'unsafe-inline'");

    const refRes = await harness.app.request("/reference");
    expect(refRes.status).toBe(200);
    expect(refRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(refRes.headers.get("x-frame-options")).toBe("DENY");
    const refCsp = refRes.headers.get("content-security-policy") ?? "";
    expect(refCsp).toContain("https://cdn.jsdelivr.net");
    expect(refCsp).toContain("'unsafe-inline'");
  });

  it("enforces Redis tiered rate limits per userId with standard RateLimit headers and 429 RATE_LIMITED", async () => {
    const adminSession = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");

    // Create a target user with a phone so we can hit the sensitive tier (max=2)
    const createUserRes = await adminSession.json("/api/users", "POST", {
      username: "rate_limit_target",
      name: "限流测试目标",
      email: "rate_limit_target@example.com",
      phone: "13800138000",
      password: "TargetPassword123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(createUserRes.status).toBe(201);
    const targetUser = (await createUserRes.json()) as { id: string };

    // Also create a second operator to prove rate-limit isolation per userId
    const secondRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "rate_limit_operator_role",
      name: "限流隔离操作员角色",
      dataScope: DATA_SCOPES.ALL,
      status: "active",
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_VIEW_PHONE],
      customDeptIds: [],
    });
    expect(secondRoleRes.status).toBe(201);
    const secondRole = (await secondRoleRes.json()) as { id: number };

    const secondUserRes = await adminSession.json("/api/users", "POST", {
      username: "rate_limit_operator",
      name: "限流隔离操作员",
      email: "rate_limit_operator@example.com",
      password: "OperatorPassword123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [secondRole.id],
    });
    expect(secondUserRes.status).toBe(201);

    // Hit sensitive endpoint `/api/users/{id}/phone` (max = 2) as Super Admin
    const first = await adminSession.request(`/api/users/${targetUser.id}/phone`);
    expect(first.status).toBe(200);
    expect(first.headers.get("ratelimit-limit")).toBe("2");
    expect(first.headers.get("ratelimit-remaining")).toBe("1");

    const second = await adminSession.request(`/api/users/${targetUser.id}/phone`);
    expect(second.status).toBe(200);
    expect(second.headers.get("ratelimit-remaining")).toBe("0");

    // Third request within window MUST return 429 RATE_LIMITED + Retry-After
    const third = await adminSession.request(`/api/users/${targetUser.id}/phone`);
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBeTruthy();
    const thirdBody = (await third.json()) as { code: string };
    expect(thirdBody.code).toBe(ERROR_CODES.RATE_LIMITED);

    // Public /api/auth-config also emits standard RateLimit headers
    const authConfigRes = await harness.app.request("/api/auth-config");
    expect(authConfigRes.status).toBe(200);
    expect(authConfigRes.headers.get("ratelimit-limit")).toBe("30");

    // Different authenticated User still has their own clean bucket (per-userId isolation!)
    const operatorSession = await harness.signIn("rate_limit_operator", "OperatorPassword123!");
    const operatorRes = await operatorSession.request(`/api/users/${targetUser.id}/phone`);
    expect(operatorRes.status).toBe(200);
    expect(operatorRes.headers.get("ratelimit-remaining")).toBe("1");
  });

  it("prevents duplicate writes under concurrent identical Idempotency-Key, replays completed responses, and rejects body mismatch", async () => {
    const adminSession = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const idempotencyKey = "idem-create-config-001";
    const body = {
      configKey: "idempotency.concurrent.test",
      name: "幂等并发测试参数",
      configValue: "v1",
      isBuiltin: false,
      remark: "created once",
    };

    // Fire two concurrent POST requests with identical Idempotency-Key
    const [resA, resB] = await Promise.all([
      adminSession.json("/api/configs", "POST", body, {
        "Idempotency-Key": idempotencyKey,
        "Accept-Language": "en-US",
      }),
      adminSession.json("/api/configs", "POST", body, {
        "Idempotency-Key": idempotencyKey,
        "Accept-Language": "en-US",
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    // One executes and returns 201; the concurrent duplicate receives 409 (in-flight) or replayed 201
    expect(statuses[0]).toBe(201);
    expect([201, 409]).toContain(statuses[1]);

    // Verify PostgreSQL has EXACTLY ONE row for this configKey
    const rows = await harness.db
      .select()
      .from(schema.sysConfigs)
      .where(eq(schema.sysConfigs.configKey, "idempotency.concurrent.test"));
    expect(rows).toHaveLength(1);

    // Subsequent sequential retry with same key & same body replays 201 + Idempotency-Replayed: true
    const replayRes = await adminSession.json("/api/configs", "POST", body, {
      "Idempotency-Key": idempotencyKey,
      "Accept-Language": "ja-JP",
    });
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("idempotency-replayed")).toBe("true");
    expect(replayRes.headers.get("content-language")).toBe("en-US");
    const replayedJson = (await replayRes.json()) as { id: number; configKey: string };
    expect(replayedJson.id).toBe(rows[0]!.id);
    expect(replayedJson.configKey).toBe("idempotency.concurrent.test");

    // Reusing same key with a DIFFERENT body returns 409 CONFLICT
    const mismatchRes = await adminSession.json(
      "/api/configs",
      "POST",
      { ...body, configValue: "tampered-value" },
      { "Idempotency-Key": idempotencyKey },
    );
    expect(mismatchRes.status).toBe(409);
    const mismatchBody = (await mismatchRes.json()) as { code: string };
    expect(mismatchBody.code).toBe(ERROR_CODES.CONFLICT);

    // Invalid Idempotency-Key header returns 400 VALIDATION_ERROR
    const invalidKeyRes = await adminSession.json("/api/configs", "POST", body, {
      "Idempotency-Key": "invalid key with spaces",
    });
    expect(invalidKeyRes.status).toBe(400);
    const invalidKeyBody = (await invalidKeyRes.json()) as { code: string };
    expect(invalidKeyBody.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
