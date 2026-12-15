import { DATA_SCOPES, PERMISSIONS } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
} from "../../support/harness";

const password = "Password123!";
const expiresAt = "2099-01-01T00:00:00.000Z";
const config = { configKey: "test.bearer", name: "Bearer test", configValue: "value" };

describe("API Key and Personal Access Token authentication", () => {
  let harness: ApiTestHarness;
  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  });
  afterAll(async () => {
    await harness?.dispose();
  });

  async function admin() {
    return harness.signIn("admin", "Admin123!");
  }

  it("scopes even Super Admin keys, attributes audited requests and revokes immediately", async () => {
    const operator = await admin();
    const body = {
      name: "Scoped caller",
      expiresAt,
      permissions: [PERMISSIONS.SYSTEM_CONFIG_CREATE],
    };
    const issued = await operator.json("/api/me/api-keys", "POST", body, {
      "Idempotency-Key": "test-token",
    });
    expect(issued.status).toBe(201);
    expect(issued.headers.get("cache-control")).toBe("no-store");
    const key = (await issued.json()) as { id: string; token: string };
    const caller = createTestSession(harness.app);
    const headers = {
      Authorization: `Bearer ${key.token}`,
      Origin: "https://another.example",
      "x-forwarded-for": "192.0.2.44",
    };

    expect((await caller.request("/api/configs", { headers })).status).toBe(403);
    expect((await caller.json("/api/configs", "POST", config, headers)).status).toBe(201);
    const listed = await operator.request("/api/me/api-keys");
    const result = (await listed.json()) as { items: { id: string }[] };
    expect(result.items.find((item) => item.id === key.id)).toMatchObject({
      id: key.id,
      prefix: key.token.slice(0, 12),
      lastUsedAt: expect.any(String),
      lastUsedIp: "192.0.2.44",
    });
    expect(JSON.stringify(result)).not.toContain(key.token);
    const logs = await operator.request("/api/logs/audit?action=system%3Aconfig%3Acreate");
    expect(((await logs.json()) as { items: unknown[] }).items).toContainEqual(
      expect.objectContaining({ apiKeyId: key.id, sessionId: null }),
    );

    expect((await operator.json(`/api/me/api-keys/${key.id}`, "DELETE")).status).toBe(200);
    expect(
      (await caller.json("/api/configs", "POST", { ...config, configKey: "test.revoked" }, headers))
        .status,
    ).toBe(401);
  });

  it("intersects live Permissions and Data Scope and rejects inactive owners", async () => {
    const operator = await admin();
    const create = await operator.json("/api/roles", "POST", {
      name: "Key reader",
      code: "key-reader",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(create.status).toBe(201);
    const role = (await create.json()) as { id: number };
    const created = await operator.json("/api/users", "POST", {
      username: "key-reader",
      email: "key-reader@example.test",
      name: "Key reader",
      password,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [role.id],
    });
    expect(created.status).toBe(201);
    const user = (await created.json()) as {
      id: string;
      username: string;
      serviceAccount: boolean;
    };
    const owner = await harness.signIn("key-reader", password);
    const path = "/api/me/api-keys";
    const input = { name: "Read Users", expiresAt, permissions: [PERMISSIONS.SYSTEM_USER_LIST] };
    expect(
      (await owner.json(path, "POST", { ...input, permissions: [PERMISSIONS.SYSTEM_USER_CREATE] }))
        .status,
    ).toBe(403);
    expect(
      (await owner.json(path, "POST", { ...input, expiresAt: "2000-01-01T00:00:00.000Z" })).status,
    ).toBe(400);
    const issued = await owner.json(path, "POST", input);
    expect(issued.status).toBe(201);
    const key = (await issued.json()) as { id: string; token: string };
    const headers = { Authorization: `Bearer ${key.token}` };
    const users = await harness.app.request("/api/users", { headers });
    expect(users.status).toBe(200);
    expect(((await users.json()) as { items: unknown[] }).items).toEqual([]);
    expect(
      (await harness.app.request(`/api/users/${harness.seeded!.superAdminUserId}`, { headers }))
        .status,
    ).toBe(403);
    expect(
      (await operator.json(`/api/roles/${role.id}`, "PATCH", { permissionCodes: [] })).status,
    ).toBe(200);
    expect((await harness.app.request("/api/users", { headers })).status).toBe(403);
    expect(
      (await operator.json(`/api/users/${user.id}/status`, "POST", { banned: true })).status,
    ).toBe(200);
    expect((await harness.app.request("/api/users", { headers })).status).toBe(401);
    expect(
      (await operator.json(`/api/users/${user.id}/status`, "POST", { banned: false })).status,
    ).toBe(200);
    expect((await harness.app.request("/api/users", { headers })).status).toBe(401);
    expect(
      (
        await operator.json(`/api/roles/${role.id}`, "PATCH", {
          permissionCodes: input.permissions,
        })
      ).status,
    ).toBe(200);
    const reenabled = await harness.signIn("key-reader", password);
    const fresh = await reenabled.json(path, "POST", input);
    expect(fresh.status).toBe(201);
    const freshKey = (await fresh.json()) as { id: string; token: string };
    const freshHeaders = { Authorization: `Bearer ${freshKey.token}` };

    const impersonator = await admin();
    const switched = impersonator.applyResponse(
      await impersonator.json(`/api/users/${user.id}/impersonate`, "POST"),
    );
    expect(switched.status).toBe(200);
    expect((await impersonator.json(path, "POST", input)).status).toBe(403);
    expect((await impersonator.json(`${path}/${freshKey.id}`, "DELETE")).status).toBe(403);
    expect((await harness.app.request("/api/users", { headers: freshHeaders })).status).toBe(200);
    expect((await operator.json(`/api/users/${user.id}`, "DELETE")).status).toBe(200);
    expect((await harness.app.request("/api/users", { headers: freshHeaders })).status).toBe(401);
  });

  it("delegates keys only for non-interactive Service Accounts", async () => {
    const operator = await admin();
    const roleResponse = await operator.json("/api/roles", "POST", {
      code: "integrator",
      name: "Integrator",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [PERMISSIONS.SYSTEM_CONFIG_LIST],
    });
    expect(roleResponse.status).toBe(201);
    const role = (await roleResponse.json()) as { id: number };
    const created = await operator.json("/api/service-accounts", "POST", {
      username: "integration-bot",
      name: "Integration Bot",
      email: "integration-bot@example.test",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [role.id],
    });
    expect(created.status).toBe(201);
    const user = (await created.json()) as {
      id: string;
      username: string;
      serviceAccount: boolean;
    };
    expect(user.serviceAccount).toBe(true);
    const anonymous = createTestSession(harness.app);
    expect(
      (await anonymous.json("/api/auth/sign-in", "POST", { username: user.username, password }))
        .status,
    ).toBe(401);
    expect(
      (
        await operator.json(`/api/users/${user.id}/reset-password`, "POST", {
          newPassword: password,
        })
      ).status,
    ).toBe(403);
    expect((await operator.json(`/api/users/${user.id}/impersonate`, "POST")).status).toBe(403);
    const path = `/api/users/${user.id}/api-keys`;
    const input = { name: "Automation", expiresAt, permissions: [PERMISSIONS.SYSTEM_CONFIG_LIST] };
    expect(
      (
        await operator.json(path, "POST", {
          ...input,
          permissions: [PERMISSIONS.SYSTEM_CONFIG_CREATE],
        })
      ).status,
    ).toBe(403);
    const issued = await operator.json(path, "POST", input);
    expect(issued.status).toBe(201);
    const key = (await issued.json()) as { id: string; token: string };
    expect(
      (
        await anonymous.request("/api/configs", {
          headers: { Authorization: `Bearer ${key.token}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await operator.json(
          `/api/users/${harness.seeded!.superAdminUserId}/api-keys`,
          "POST",
          input,
        )
      ).status,
    ).toBe(403);
  });
});
