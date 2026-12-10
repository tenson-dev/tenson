import { schema } from "@workspace/db";
import { DATA_SCOPES, PERMISSIONS, REDACTED_VALUE } from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness } from "./test-utils/harness";

describe("Spec 06-03 — Non-blocking Redis Cache Monitor (SCAN, UNLINK, redaction & RBAC)", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("serves Redis INFO metrics, paginates keys via SCAN, redacts sensitive values, unlinks safely, and enforces RBAC", async () => {
    const admin = await harness.signIn("admin", "Admin123!");

    // Create an unprivileged User and a read-only cache monitor User
    const readOnlyRoleRes = await admin.json("/api/roles", "POST", {
      name: "缓存只读巡检员",
      code: "cache_readonly",
      dataScope: DATA_SCOPES.SELF,
      status: "active",
      permissionCodes: [PERMISSIONS.MONITOR_CACHE_LIST],
      customDeptIds: [],
    });
    expect(readOnlyRoleRes.status).toBe(201);
    const readOnlyRole = (await readOnlyRoleRes.json()) as { id: number };

    const createUser = async (username: string, roleIds: number[]) => {
      const res = await admin.json("/api/users", "POST", {
        username,
        name: username,
        email: `${username}@example.com`,
        password: "Password123!",
        deptId: harness.seeded!.rootDepartment.id,
        roleIds,
      });
      expect(res.status).toBe(201);
    };

    await createUser("cache_viewer", [readOnlyRole.id]);
    await createUser("cache_none", []);

    const viewer = await harness.signIn("cache_viewer", "Password123!");
    const noPerm = await harness.signIn("cache_none", "Password123!");

    // 1. Unauthorized User gets 403; read-only viewer cannot delete
    expect((await noPerm.request("/api/monitor/cache/overview")).status).toBe(403);
    expect((await noPerm.request("/api/monitor/cache/keys?namespace=dict")).status).toBe(403);
    expect((await viewer.json("/api/monitor/cache/namespace/dict", "DELETE")).status).toBe(403);

    // 2. Seed multi-batch keys across dict, config (including sensitive), idempotency, and outside namespace
    const pipeline = harness.redis.pipeline();
    for (let i = 1; i <= 25; i += 1) {
      pipeline.set(
        `dict:type:batch_${String(i).padStart(2, "0")}`,
        JSON.stringify([{ label: `L${i}`, value: `v${i}` }]),
        "EX",
        600,
      );
    }
    pipeline.set(
      "config:key:smtp.api_secret",
      JSON.stringify({
        configKey: "smtp.api_secret",
        name: "SMTP Secret",
        configValue: "raw-smtp-secret-999",
        isBuiltin: false,
      }),
      "EX",
      600,
    );
    pipeline.set(
      "idemp:sample_hash_1",
      JSON.stringify({
        state: "completed",
        status: 200,
        contentType: "application/json",
        bodyHash: "abc",
        body: JSON.stringify({ id: "u1", phone: "13812348888", secret: "top-secret" }),
      }),
      "EX",
      600,
    );
    pipeline.set("unmanaged:foreign_key", "must-not-be-accessible", "EX", 600);
    await pipeline.exec();

    // 3. Overview parses INFO & DBSIZE cleanly
    const overviewRes = await viewer.request("/api/monitor/cache/overview");
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      redisVersion: string;
      totalKeys: number;
      usedMemoryBytes: number;
      namespaces: Array<{ id: string; prefix: string }>;
    };
    expect(overview.redisVersion).toBeTruthy();
    expect(overview.totalKeys).toBeGreaterThanOrEqual(28);
    expect(overview.usedMemoryBytes).toBeGreaterThan(0);
    expect(overview.namespaces.map((n) => n.id)).toEqual(
      expect.arrayContaining(["auth", "authz", "dict", "config", "rateLimit", "idempotency"]),
    );

    for (const [locale, label, description] of [
      ["zh-CN", "认证会话", "键名与值均强制脱敏"],
      ["en-US", "Authentication sessions", "Key names and values are masked"],
      ["ja-JP", "認証セッション", "キー名と値はマスク"],
    ] as const) {
      const response = await viewer.request("/api/monitor/cache/overview", {
        headers: { "accept-language": locale },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-language")).toBe(locale);
      const body = (await response.json()) as { namespaces: Array<{ id: string }> };
      expect(body.namespaces.find((namespace) => namespace.id === "auth")).toMatchObject({
        prefix: "ba:",
        label,
        description: expect.stringContaining(description),
      });
    }

    // 4. Cursor-based SCAN traverses all 25 dict:type:batch_* keys without KEYS *
    const seenDictKeys = new Set<string>();
    let cursor = "0";
    let iterations = 0;
    do {
      const pageRes = await viewer.request(
        `/api/monitor/cache/keys?namespace=dict&cursor=${cursor}&pageSize=10`,
      );
      expect(pageRes.status).toBe(200);
      const pageBody = (await pageRes.json()) as {
        items: Array<{ key: string; displayKey: string; type: string; ttlSeconds: number }>;
        nextCursor: string;
        hasMore: boolean;
      };
      for (const item of pageBody.items) {
        seenDictKeys.add(item.displayKey);
        expect(item.type).toBe("string");
        expect(item.ttlSeconds).toBeGreaterThan(0);
      }
      cursor = pageBody.nextCursor;
      iterations += 1;
      expect(iterations).toBeLessThan(20);
    } while (cursor !== "0");
    expect(seenDictKeys.size).toBeGreaterThanOrEqual(25);

    // 5. Sensitive namespaces redact tokens, secrets, and config values; foreign keys are blocked (403)
    const authKeysRes = await viewer.request("/api/monitor/cache/keys?namespace=auth&pageSize=20");
    expect(authKeysRes.status).toBe(200);
    const authKeysBody = (await authKeysRes.json()) as {
      items: Array<{ key: string; displayKey: string }>;
    };
    expect(authKeysBody.items.length).toBeGreaterThan(0);
    // Auth key handles must use opaque encrypted refs, never raw session tokens
    expect(authKeysBody.items.every((item) => item.key.startsWith("ref:"))).toBe(true);

    const firstAuthInspectRes = await viewer.request(
      `/api/monitor/cache/value?key=${encodeURIComponent(authKeysBody.items[0]!.key)}`,
    );
    expect(firstAuthInspectRes.status).toBe(200);
    const firstAuthInspect = (await firstAuthInspectRes.json()) as {
      redacted: boolean;
      preview: string;
    };
    expect(firstAuthInspect.redacted).toBe(true);
    expect(firstAuthInspect.preview).toContain(REDACTED_VALUE);

    const sensitiveConfigRes = await viewer.request(
      `/api/monitor/cache/value?key=${encodeURIComponent("config:key:smtp.api_secret")}`,
    );
    expect(sensitiveConfigRes.status).toBe(200);
    const sensitiveConfigBody = (await sensitiveConfigRes.json()) as {
      redacted: boolean;
      preview: string;
    };
    expect(sensitiveConfigBody.redacted).toBe(true);
    expect(sensitiveConfigBody.preview).not.toContain("raw-smtp-secret-999");
    expect(sensitiveConfigBody.preview).toContain(REDACTED_VALUE);

    const idempRes = await viewer.request(
      `/api/monitor/cache/value?key=${encodeURIComponent("idemp:sample_hash_1")}`,
    );
    expect(idempRes.status).toBe(200);
    const idempBody = (await idempRes.json()) as { redacted: boolean; preview: string };
    expect(idempBody.redacted).toBe(true);
    expect(idempBody.preview).not.toContain("13812348888");
    expect(idempBody.preview).not.toContain("top-secret");

    // Unmanaged foreign key and raw unencrypted ba: session keys must be rejected with 403 on inspect & delete
    const rawAuthKeyRes = await admin.request(
      `/api/monitor/cache/value?key=${encodeURIComponent("ba:raw-unencrypted-token")}`,
      { headers: { "accept-language": "en-US" } },
    );
    expect(rawAuthKeyRes.status).toBe(403);
    expect(await rawAuthKeyRes.json()).toMatchObject({
      message: expect.stringContaining("system-issued handle"),
    });
    expect(
      (
        await admin.request(
          `/api/monitor/cache/value?key=${encodeURIComponent("unmanaged:foreign_key")}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await admin.json(
          `/api/monitor/cache/key?key=${encodeURIComponent("unmanaged:foreign_key")}`,
          "DELETE",
        )
      ).status,
    ).toBe(403);

    // 6. Single-key UNLINK & namespace clear via SCAN+UNLINK work and emit Audit Logs
    const delSingleRes = await admin.json(
      `/api/monitor/cache/key?key=${encodeURIComponent("dict:type:batch_01")}`,
      "DELETE",
    );
    expect(delSingleRes.status).toBe(200);
    expect(await delSingleRes.json()).toEqual({
      deleted: true,
      displayKey: "dict:type:batch_01",
      namespace: "dict",
    });
    expect(await harness.redis.get("dict:type:batch_01")).toBeNull();

    const clearDictRes = await admin.json("/api/monitor/cache/namespace/dict", "DELETE");
    expect(clearDictRes.status).toBe(200);
    const clearDictBody = (await clearDictRes.json()) as {
      namespace: string;
      clearedKeys: number;
    };
    expect(clearDictBody.namespace).toBe("dict");
    expect(clearDictBody.clearedKeys).toBeGreaterThanOrEqual(24);
    expect(await harness.redis.get("dict:type:batch_25")).toBeNull();
    // Unmanaged key untouched
    expect(await harness.redis.get("unmanaged:foreign_key")).toBe("must-not-be-accessible");

    const auditRows = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "monitor:cache:clear-namespace"))
      .orderBy(desc(schema.sysAuditLogs.id))
      .limit(1);
    expect(auditRows.length).toBe(1);
    expect(auditRows[0]!.statusCode).toBe(200);

    // 7. Read-only `bull:` namespace allows SCAN & preview, but blocks single-key and prefix UNLINK with 403
    await harness.redis.set(
      "bull:scheduled-jobs:meta",
      JSON.stringify({ paused: false, version: "bullmq:6" }),
      "EX",
      600,
    );
    const overviewAfterRes = await admin.request("/api/monitor/cache/overview");
    expect(overviewAfterRes.status).toBe(200);
    const overviewAfterBody = (await overviewAfterRes.json()) as {
      namespaces: Array<{ id: string; readOnly: boolean }>;
    };
    expect(overviewAfterBody.namespaces.find((ns) => ns.id === "bull")?.readOnly).toBe(true);

    const bullKeysRes = await admin.request("/api/monitor/cache/keys?namespace=bull");
    expect(bullKeysRes.status).toBe(200);
    const bullKeysBody = (await bullKeysRes.json()) as { items: Array<{ displayKey: string }> };
    expect(bullKeysBody.items.some((item) => item.displayKey === "bull:scheduled-jobs:meta")).toBe(
      true,
    );

    expect(
      (
        await admin.json(
          `/api/monitor/cache/key?key=${encodeURIComponent("bull:scheduled-jobs:meta")}`,
          "DELETE",
        )
      ).status,
    ).toBe(403);
    expect((await admin.json("/api/monitor/cache/namespace/bull", "DELETE")).status).toBe(403);
    expect(await harness.redis.get("bull:scheduled-jobs:meta")).toContain("bullmq:6");
  });
});
