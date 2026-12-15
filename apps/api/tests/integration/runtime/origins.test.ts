import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness, TEST_BASE_URL } from "../../support/harness";

const otherOrigin = "https://other.example.com";
const profile = "/api/me/profile";

describe("Cookie Session write origins", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("sends no CORS headers or successful preflight by default", async () => {
    const headers = { origin: otherOrigin, "access-control-request-method": "GET" };
    const preflight = await harness.app.request("/api/public/settings", {
      method: "OPTIONS",
      headers,
    });
    expect(preflight.ok).toBe(false);
    expect(preflight.headers.has("access-control-allow-origin")).toBe(false);
    const response = await harness.app.request("/api/public/settings", { headers });
    expect(response.status).toBe(200);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
  });

  it("rejects untrusted writes before handling any OpenAPI operation or queue mutation", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const { paths } = (await (await harness.app.request("/doc")).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const writes = Object.entries(paths).flatMap(([path, operations]) =>
      Object.keys(operations)
        .filter((method) => ["post", "put", "patch", "delete"].includes(method))
        .map((method) => ({
          method: method.toUpperCase(),
          path: path.replaceAll(/\{[^}]+\}/g, "1"),
        })),
    );
    expect(writes).toContainEqual({ method: "PATCH", path: profile });
    writes.push({ method: "PUT", path: "/api/monitor/queues/api/queues/scheduled-jobs/pause" });
    for (const { method, path } of writes) {
      const response = await admin.request(path, { method, headers: { origin: otherOrigin } });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({ messageKey: "errors.untrustedOrigin" });
    }
    expect((await admin.request("/api/me", { headers: { origin: otherOrigin } })).status).toBe(200);
  });

  it("checks Origin first, rejects cross-site metadata and checks Referer on older clients", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const update = (headers: Record<string, string>) =>
      admin.json(profile, "PATCH", { name: "Updated" }, headers);
    expect((await update({ referer: otherOrigin + "/page" })).status).toBe(403);
    expect((await update({ referer: "invalid" })).status).toBe(403);
    expect((await update({ "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await update({ "sec-fetch-site": "cross-site", referer: TEST_BASE_URL })).status).toBe(
      403,
    );
    expect(
      (
        await update({
          origin: otherOrigin,
          referer: TEST_BASE_URL,
          authorization: "Bearer unused",
        })
      ).status,
    ).toBe(403);
    expect((await update({ referer: TEST_BASE_URL + "/settings" })).status).toBe(200);
    expect((await update({ "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect((await update({ origin: TEST_BASE_URL })).status).toBe(200);
  });
});

describe("Optional API CORS allowlist", () => {
  const client = "https://client.example.com";
  const trusted = "https://admin.example.com";
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      trustedOrigins: [TEST_BASE_URL, trusted],
      corsAllowedOrigins: [client, trusted],
    });
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("leaves ordinary OPTIONS requests to the application without preflight headers", async () => {
    const response = await harness.app.request(profile, { method: "OPTIONS" });
    expect(response.headers.has("access-control-allow-methods")).toBe(false);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
  });

  it("accepts an allowlisted preflight and rejects unlisted origins on preflight and actual requests", async () => {
    const preflight = (origin: string) =>
      harness.app.request(profile, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "PATCH",
          "access-control-request-headers": "content-type",
        },
      });
    const allowed = await preflight(client);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(client);
    expect(allowed.headers.get("access-control-allow-methods")).toContain("PATCH");
    expect(allowed.headers.get("access-control-allow-headers")).toContain("content-type");
    expect(allowed.headers.get("vary")).toContain("Origin");
    const publicPath = "/api/public/settings";
    const response = await harness.app.request(publicPath, { headers: { origin: client } });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(client);
    expect(response.headers.has("access-control-allow-credentials")).toBe(false);
    for (const denied of [
      await preflight(otherOrigin),
      await harness.app.request(publicPath, { headers: { origin: otherOrigin } }),
    ]) {
      expect(denied.status).toBe(403);
      expect(denied.headers.has("access-control-allow-origin")).toBe(false);
    }
  });

  it("requires separate Cookie Session trust and preserves same-origin Admin writes", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const update = (origin: string) =>
      admin.json(profile, "PATCH", { name: "Allowed" }, { origin });
    expect((await update(client)).status).toBe(403);
    expect((await update(TEST_BASE_URL)).status).toBe(200);
    const allowed = await update(trusted);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(trusted);
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
  });
});
