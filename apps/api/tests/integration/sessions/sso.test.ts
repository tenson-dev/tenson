import { DATA_SCOPES, PERMISSIONS } from "@workspace/shared";
import { allowInsecureRequests } from "openid-client";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createOidcProvider } from "../../../src/modules/sso/providers";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  type TestSession,
} from "../../support/harness";
import { startOidcProvider } from "../../support/oidc-provider";

describe("Enterprise OIDC sign-in", () => {
  let harness: ApiTestHarness;
  let oidc: Awaited<ReturnType<typeof startOidcProvider>>;
  const provider = "company";
  const start = `/api/auth/sso/${provider}/start`;

  beforeAll(async () => {
    oidc = await startOidcProvider();
    const provisioning = { deptId: 0, roleId: 0 };
    const identityProvider = createOidcProvider(
      {
        id: provider,
        issuer: oidc.issuer,
        clientId: "admin",
        clientSecret: "oidc-test-secret",
        name: "Company",
        autoProvision: provisioning,
      },
      // oxlint-disable-next-line typescript/no-deprecated -- the fixture listens on loopback HTTP only
      { execute: [allowInsecureRequests] },
    );
    harness = await createApiTestHarness({
      seed: true,
      identityProviders: [identityProvider],
      rateLimit: { enabled: false },
    });
    const admin = await harness.signIn("admin", "Admin123!");
    const role = await admin.json("/api/roles", "POST", {
      code: "sso-role",
      name: "SSO Role",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    expect(role.status).toBe(201);
    provisioning.roleId = ((await role.json()) as { id: number }).id;
    provisioning.deptId = harness.seeded!.rootDepartment.id;
  });

  afterAll(async () => {
    await harness?.dispose();
    await oidc?.close();
  });

  async function authorize(browser: TestSession, path: string, body?: unknown) {
    const response = browser.applyResponse(await browser.json(path, "POST", body));
    expect(response.status).toBe(200);
    const authorizationUrl = new URL(
      ((await response.json()) as { authorizationUrl: string }).authorizationUrl,
    );
    expect(authorizationUrl.searchParams.get("nonce")).toBeTruthy();
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    const redirect = await fetch(authorizationUrl, { redirect: "manual" });
    const callback = new URL(redirect.headers.get("location")!);
    return { path: callback.pathname + callback.search, authorizationUrl };
  }

  it("binds browser state, verifies PKCE and nonce and consumes each flow once", async () => {
    const browser = createTestSession(harness.app);
    const { path } = await authorize(browser, start);
    const before = oidc.tokenExchanges;
    expect((await harness.app.request(path)).status).toBe(400);
    expect(oidc.tokenExchanges).toBe(before);
    oidc.setBadNonce(true);
    expect((await browser.request(path)).status).toBe(400);
    oidc.setBadNonce(false);
    expect((await browser.request(path)).status).toBe(400);
    expect(oidc.tokenExchanges).toBe(before + 1);
    const second = await authorize(browser, start);
    oidc.setBadPkce(true);
    expect((await browser.request(second.path)).status).toBe(400);
    oidc.setBadPkce(false);
    expect((await browser.request("/api/me")).status).toBe(401);
  });

  it("provisions a passwordless User, completes required MFA through reauthentication and protects the last identity", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    expect(
      (
        await admin.json("/api/settings/security", "PATCH", {
          "sys.security.mfaPolicy": "required_roles",
          "sys.security.mfaRequiredRoles": "sso-role",
        })
      ).status,
    ).toBe(200);
    const browser = createTestSession(harness.app);
    const providers = await browser.request("/api/auth/sso/providers");
    expect(await providers.json()).toEqual([{ id: provider, name: "Company" }]);
    const login = await authorize(browser, start);
    const finished = browser.applyResponse(await browser.request(login.path));
    expect(finished.status).toBe(302);
    expect(finished.headers.get("location")).toBe("/");
    expect((await browser.request("/api/me")).status).toBe(403);

    const status = await browser.request("/api/me/identities");
    expect(status.status).toBe(200);
    const { hasPassword, identities } = (await status.json()) as {
      hasPassword: boolean;
      identities: { id: string }[];
    };
    expect(hasPassword).toBe(false);
    expect(identities).toHaveLength(1);
    expect((await browser.json("/api/me/mfa/totp/setup", "POST", {})).status).toBe(403);

    const reauth = await authorize(browser, `/api/me/identities/${provider}/reauthenticate`, {
      fromSetup: true,
    });
    expect(reauth.authorizationUrl.searchParams.get("max_age")).toBe("0");
    const result = browser.applyResponse(await browser.request(reauth.path));
    expect(result.status).toBe(302);
    expect(result.headers.get("location")).toBe("/mfa-setup");
    const setup = await browser.json("/api/me/mfa/totp/setup", "POST", {});
    expect(setup.status).toBe(200);
    const { secret } = (await setup.json()) as { secret: string };
    const totp = new TOTP({ secret: Secret.fromBase32(secret) });
    expect(
      (
        await browser.json("/api/me/mfa/totp/verify", "POST", {
          code: totp.generate({ timestamp: Date.now() - 30_000 }),
        })
      ).status,
    ).toBe(200);
    expect((await browser.request("/api/me")).status).toBe(200);
    expect(
      (await browser.json(`/api/me/identities/${identities[0]!.id}/unlink`, "POST", {})).status,
    ).toBe(409);

    const nextBrowser = createTestSession(harness.app);
    const next = await authorize(nextBrowser, start);
    const nextResult = nextBrowser.applyResponse(await nextBrowser.request(next.path));
    expect(nextResult.headers.get("location")).toBe("/login?ssoMfa=true");
    expect((await nextBrowser.request("/api/me")).status).toBe(401);
    expect(
      (
        await nextBrowser
          .json("/api/auth/mfa/verify", "POST", { method: "totp", code: totp.generate() })
          .then((response) => nextBrowser.applyResponse(response))
      ).status,
    ).toBe(200);
    expect((await nextBrowser.request("/api/me")).status).toBe(200);
  });

  it("never auto-links by email and lets the authenticated User bind and unlink", async () => {
    const browser = await harness.signIn("admin", "Admin123!");
    oidc.setIdentity("existing-admin-identity", "admin@example.com");
    const anonymous = createTestSession(harness.app);
    const existing = await authorize(anonymous, start);
    expect((await anonymous.request(existing.path)).status).toBe(409);
    const binding = await authorize(browser, `/api/me/identities/${provider}/bind`, {
      currentPassword: "Admin123!",
    });
    expect((await browser.request(binding.path)).status).toBe(302);
    const { identities } = (await (await browser.request("/api/me/identities")).json()) as {
      identities: { id: string }[];
    };
    expect(identities).toHaveLength(1);
    expect(
      (
        await browser.json(`/api/me/identities/${identities[0]!.id}/unlink`, "POST", {
          currentPassword: "Admin123!",
        })
      ).status,
    ).toBe(200);
    expect(await (await browser.request("/api/me/identities")).json()).toMatchObject({
      identities: [],
    });
  });
});
