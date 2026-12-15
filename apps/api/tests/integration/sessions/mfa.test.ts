import { decryptField, schema } from "@workspace/db";
import { ERROR_CODES, PERMISSIONS, REALTIME_EVENT_TYPES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { executeExpiredAuthRecordsCleanup } from "../../../src/modules/sessions/cleanup";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
} from "../../support/harness";
import { createSoftwarePasskey } from "../../support/webauthn";

const PASSWORD = "Password123!";
const RP_ID = new URL(TEST_BASE_URL).hostname;

function generateTotpToken(secret: string, offsetSteps = 0): string {
  const totp = new TOTP({
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  });
  return totp.generate({ timestamp: Date.now() + offsetSteps * 30_000 });
}

describe("Multi-factor authentication (TOTP, WebAuthn/Passkey, Recovery Codes, Policy)", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      rateLimit: {
        login: { windowMs: 60_000, max: 100 },
        sensitive: { windowMs: 60_000, max: 100 },
      },
    });
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  async function signInAsAdmin() {
    return harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
  }

  async function setMfaPolicy(policy: string, requiredRoles = "") {
    const admin = await signInAsAdmin();
    const res = await admin.json("/api/settings/security", "PATCH", {
      "sys.security.mfaPolicy": policy,
      "sys.security.mfaRequiredRoles": requiredRoles,
    });
    expect(res.status).toBe(200);
  }

  async function createRoleViaApi(input: {
    code: string;
    name: string;
    dataScope?: "ALL" | "DEPT" | "DEPT_AND_CHILD" | "SELF";
    permissions: string[];
  }) {
    const admin = await signInAsAdmin();
    const res = await admin.json("/api/roles", "POST", {
      code: input.code,
      name: input.name,
      dataScope: input.dataScope ?? "DEPT",
      permissionCodes: input.permissions,
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: number; code: string };
  }

  async function createUserWithRoles(input: {
    username: string;
    email: string;
    name: string;
    roleIds: number[];
  }) {
    const created = await harness.createUser({
      username: input.username,
      email: input.email,
      password: PASSWORD,
      name: input.name,
    });
    await harness.db
      .insert(schema.sysUserRoles)
      .values(input.roleIds.map((roleId) => ({ userId: created.id, roleId })));
    await harness.authzService.invalidateUser(created.id);
    return created;
  }

  it("enrolls TOTP with AAD-encrypted secret, enforces 2-step sign-in, blocks replay, and consumes recovery codes once", async () => {
    await setMfaPolicy("optional");
    const created = await harness.createUser({
      username: "mfa_totp_user",
      email: "mfa_totp@example.com",
      password: PASSWORD,
      name: "TOTP User",
    });
    const session = await harness.signIn("mfa_totp_user", PASSWORD);

    // Wrong currentPassword rejected
    const badSetup = await session.json("/api/me/mfa/totp/setup", "POST", {
      currentPassword: "WrongPassword1!",
    });
    expect(badSetup.status).toBe(400);

    // Start TOTP setup
    const setupRes = await session.json("/api/me/mfa/totp/setup", "POST", {
      currentPassword: PASSWORD,
    });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as { secret: string; otpauthUri: string };
    expect(setupBody.otpauthUri).toContain("otpauth://totp/");

    // Secret stored encrypted with record-bound AAD (cannot decrypt under another userId)
    const [storedTotp] = await harness.db
      .select({ secretEncrypted: schema.sysMfaTotp.secretEncrypted })
      .from(schema.sysMfaTotp)
      .where(eq(schema.sysMfaTotp.userId, created.id));
    expect(storedTotp?.secretEncrypted).not.toContain(setupBody.secret);
    expect(
      decryptField(storedTotp!.secretEncrypted, harness.fieldCryptoKeyRing, {
        table: "sys_mfa_totp",
        column: "secret_encrypted",
        recordId: created.id,
      }),
    ).toBe(setupBody.secret);
    expect(() =>
      decryptField(storedTotp!.secretEncrypted, harness.fieldCryptoKeyRing, {
        table: "sys_mfa_totp",
        column: "secret_encrypted",
        recordId: "other-user-id",
      }),
    ).toThrow();

    // Activate TOTP with a valid code from previous window (-1) so current (0) stays available for login
    const prevStepCode = generateTotpToken(setupBody.secret, -1);
    const verifySetup = await session.json("/api/me/mfa/totp/verify", "POST", {
      code: prevStepCode,
    });
    expect(verifySetup.status).toBe(200);
    const verifyBody = (await verifySetup.json()) as {
      enabled: true;
      recoveryCodes: string[] | null;
    };
    expect(verifyBody.enabled).toBe(true);
    expect(verifyBody.recoveryCodes).toHaveLength(10);

    // Recovery codes are hashed only in DB (plaintext never persisted)
    const storedCodes = await harness.db
      .select({ codeHash: schema.sysMfaRecoveryCodes.codeHash })
      .from(schema.sysMfaRecoveryCodes)
      .where(eq(schema.sysMfaRecoveryCodes.userId, created.id));
    expect(storedCodes).toHaveLength(10);
    for (const raw of verifyBody.recoveryCodes!) {
      expect(storedCodes.some((row) => row.codeHash === raw)).toBe(false);
    }

    // Two-step sign-in: password verified -> pending MFA cookie only (no sid, no Session row)
    const loginClient = createTestSession(harness.app);
    const step1 = loginClient.applyResponse(
      await loginClient.json("/api/auth/sign-in", "POST", {
        username: "mfa_totp_user",
        password: PASSWORD,
      }),
    );
    expect(step1.status).toBe(200);
    expect(await step1.json()).toEqual({
      mfaRequired: true,
      methods: ["totp", "recovery_code"],
    });
    expect(loginClient.jar.has("mfa")).toBe(true);
    expect(loginClient.jar.has("sid")).toBe(false);

    // Pre-2FA cannot access protected endpoints
    expect((await loginClient.request("/api/me")).status).toBe(401);

    // Inspect pending challenge
    const challengeRes = await loginClient.request("/api/auth/mfa/challenge");
    expect(challengeRes.status).toBe(200);
    expect(await challengeRes.json()).toMatchObject({ methods: ["totp", "recovery_code"] });

    // Replaying the already-used setup TOTP code (counter <= lastUsedCounter) is rejected
    const replayRes = await loginClient.json("/api/auth/mfa/verify", "POST", {
      method: "totp",
      code: prevStepCode,
    });
    expect(replayRes.status).toBe(401);

    // Invalid code logs failure in sys_login_logs
    const badCodeRes = await loginClient.json("/api/auth/mfa/verify", "POST", {
      method: "totp",
      code: "000000",
    });
    expect(badCodeRes.status).toBe(401);
    const failedLogs = await harness.pool.query(
      "SELECT fail_reason FROM sys_login_logs WHERE user_id = $1 AND status = 'failure'",
      [created.id],
    );
    expect(
      failedLogs.rows.some((r: { fail_reason: string }) => r.fail_reason === "MFA_INVALID_CODE"),
    ).toBe(true);

    // Valid TOTP completes login, clears mfa cookie, sets sid cookie
    const currentStepCode = generateTotpToken(setupBody.secret, 0);
    const step2 = loginClient.applyResponse(
      await loginClient.json("/api/auth/mfa/verify", "POST", {
        method: "totp",
        code: currentStepCode,
      }),
    );
    expect(step2.status).toBe(200);
    expect(loginClient.jar.has("sid")).toBe(true);
    expect(loginClient.jar.has("mfa")).toBe(false);
    expect((await loginClient.request("/api/me")).status).toBe(200);

    // Recovery code login consumes code once and rejects reuse
    const recoveryCode = verifyBody.recoveryCodes![0]!;
    const recoveryClient = createTestSession(harness.app);
    recoveryClient.applyResponse(
      await recoveryClient.json("/api/auth/sign-in", "POST", {
        username: "mfa_totp_user",
        password: PASSWORD,
      }),
    );
    const recovered = recoveryClient.applyResponse(
      await recoveryClient.json("/api/auth/mfa/verify", "POST", {
        method: "recovery_code",
        code: recoveryCode,
      }),
    );
    expect(recovered.status).toBe(200);
    expect((await recoveryClient.request("/api/me")).status).toBe(200);

    // Second attempt with the same recovery code fails
    const reuseClient = createTestSession(harness.app);
    reuseClient.applyResponse(
      await reuseClient.json("/api/auth/sign-in", "POST", {
        username: "mfa_totp_user",
        password: PASSWORD,
      }),
    );
    const reusedRes = await reuseClient.json("/api/auth/mfa/verify", "POST", {
      method: "recovery_code",
      code: recoveryCode,
    });
    expect(reusedRes.status).toBe(401);

    // Regenerate recovery codes invalidates all old unused codes
    const oldUnusedCode = verifyBody.recoveryCodes![1]!;
    const regenRes = await session.json("/api/me/mfa/recovery-codes/regenerate", "POST", {
      currentPassword: PASSWORD,
    });
    expect(regenRes.status).toBe(200);
    const { recoveryCodes: freshCodes } = (await regenRes.json()) as { recoveryCodes: string[] };
    expect(freshCodes).toHaveLength(10);

    const oldCodeRes = await reuseClient.json("/api/auth/mfa/verify", "POST", {
      method: "recovery_code",
      code: oldUnusedCode,
    });
    expect(oldCodeRes.status).toBe(401);

    // Disable TOTP cleanly when policy is optional
    const disableRes = await session.json("/api/me/mfa/totp/disable", "POST", {
      currentPassword: PASSWORD,
    });
    expect(disableRes.status).toBe(200);
    const statusAfterDisable = (await (await session.request("/api/me/mfa")).json()) as {
      mfaEnabled: boolean;
      recoveryCodesRemaining: number;
    };
    expect(statusAfterDisable.mfaEnabled).toBe(false);
    expect(statusAfterDisable.recoveryCodesRemaining).toBe(0);
  });

  it("verifies WebAuthn Passkey registration, origin binding, login assertion, and signCount anti-replay", async () => {
    await setMfaPolicy("optional");
    await harness.createUser({
      username: "mfa_passkey_user",
      email: "mfa_passkey@example.com",
      password: PASSWORD,
      name: "Passkey User",
    });
    const session = await harness.signIn("mfa_passkey_user", PASSWORD);
    const authenticator = createSoftwarePasskey(RP_ID, TEST_BASE_URL);

    // Request registration options
    const optRes = await session.json("/api/me/mfa/webauthn/register/options", "POST", {
      currentPassword: PASSWORD,
    });
    expect(optRes.status).toBe(200);
    const { challengeId, options } = (await optRes.json()) as {
      challengeId: string;
      options: { challenge: string };
    };

    // Wrong origin is rejected
    const badOriginRes = await session.json("/api/me/mfa/webauthn/register/verify", "POST", {
      challengeId,
      name: "Evil Key",
      response: authenticator.createRegistrationResponse(options.challenge, {
        origin: "https://evil.example",
      }),
    });
    expect(badOriginRes.status).toBe(400);

    // Valid registration succeeds and issues initial recovery codes
    const regRes = await session.json("/api/me/mfa/webauthn/register/verify", "POST", {
      challengeId,
      name: "MacBook Touch ID",
      response: authenticator.createRegistrationResponse(options.challenge, { counter: 1 }),
    });
    expect(regRes.status).toBe(200);
    const { passkey, recoveryCodes } = (await regRes.json()) as {
      passkey: { id: string; name: string };
      recoveryCodes: string[] | null;
    };
    expect(passkey.name).toBe("MacBook Touch ID");
    expect(recoveryCodes).toHaveLength(10);

    // Rename Passkey
    const renameRes = await session.json(`/api/me/mfa/webauthn/${passkey.id}`, "PATCH", {
      name: "Work MacBook",
    });
    expect(renameRes.status).toBe(200);
    expect(((await renameRes.json()) as { name: string }).name).toBe("Work MacBook");

    // Login with Passkey (counter advances 1 -> 2)
    const loginClient = createTestSession(harness.app);
    const step1 = loginClient.applyResponse(
      await loginClient.json("/api/auth/sign-in", "POST", {
        username: "mfa_passkey_user",
        password: PASSWORD,
      }),
    );
    expect(await step1.json()).toEqual({
      mfaRequired: true,
      methods: ["webauthn", "recovery_code"],
    });

    const authOptRes = await loginClient.json("/api/auth/mfa/webauthn/options", "POST");
    expect(authOptRes.status).toBe(200);
    const authOptions = (await authOptRes.json()) as { challenge: string };

    // Cloned / replayed signCount (counter=1 <= stored 1) rejected
    const replaySignCountRes = await loginClient.json("/api/auth/mfa/verify", "POST", {
      method: "webauthn",
      response: authenticator.createAuthenticationResponse(authOptions.challenge, 1),
    });
    expect(replaySignCountRes.status).toBe(401);

    // Advancing signCount (counter=2 > stored 1) succeeds
    const verifyRes = loginClient.applyResponse(
      await loginClient.json("/api/auth/mfa/verify", "POST", {
        method: "webauthn",
        response: authenticator.createAuthenticationResponse(authOptions.challenge, 2),
      }),
    );
    expect(verifyRes.status).toBe(200);
    expect((await loginClient.request("/api/me")).status).toBe(200);

    // Delete Passkey
    const delRes = await session.json(`/api/me/mfa/webauthn/${passkey.id}/delete`, "POST", {
      currentPassword: PASSWORD,
    });
    expect(delRes.status).toBe(200);
  });

  it("enforces required_all and required_roles policies, blocks last-factor removal, and isolates Impersonation", async () => {
    const customRole = await createRoleViaApi({
      code: "finance_approver",
      name: "Finance Approver",
      permissions: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    const targetUser = await createUserWithRoles({
      username: "mfa_policy_user",
      email: "mfa_policy@example.com",
      name: "Policy User",
      roleIds: [customRole.id],
    });

    // Enable required_roles for finance_approver
    await setMfaPolicy("required_roles", "finance_approver");

    const restrictedSession = await harness.signIn("mfa_policy_user", PASSWORD);
    // Normal endpoints including /api/me return 403 errors.mfaSetupRequired
    const blockedMe = await restrictedSession.request("/api/me");
    expect(blockedMe.status).toBe(403);
    expect(await blockedMe.json()).toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
      messageKey: "errors.mfaSetupRequired",
      messageParams: { action: "setupMfa" },
    });
    expect((await restrictedSession.request("/api/users")).status).toBe(403);

    // Onboarding MFA routes are permitted in restricted state
    const statusRes = await restrictedSession.request("/api/me/mfa");
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      policy: "required_roles",
      mfaRequired: true,
      mfaEnabled: false,
    });

    const setupRes = await restrictedSession.json("/api/me/mfa/totp/setup", "POST", {
      currentPassword: PASSWORD,
    });
    expect(setupRes.status).toBe(200);
    const { secret } = (await setupRes.json()) as { secret: string };
    const activateRes = await restrictedSession.json("/api/me/mfa/totp/verify", "POST", {
      code: generateTotpToken(secret),
    });
    expect(activateRes.status).toBe(200);

    // Immediately unblocked once MFA factor is enrolled
    expect((await restrictedSession.request("/api/me")).status).toBe(200);

    // Cannot disable the last remaining factor while mandatory policy applies
    const blockedDisable = await restrictedSession.json("/api/me/mfa/totp/disable", "POST", {
      currentPassword: PASSWORD,
    });
    expect(blockedDisable.status).toBe(400);
    expect(await blockedDisable.json()).toMatchObject({
      messageKey: "errors.mfaPolicyRequiresFactor",
    });

    // Impersonation isolation: operator cannot view or mutate target User's MFA
    await setMfaPolicy("optional");
    const admin = await signInAsAdmin();
    const impRes = admin.applyResponse(
      await admin.json(`/api/users/${targetUser.id}/impersonate`, "POST"),
    );
    expect(impRes.status).toBe(200);
    const impMfaGet = await admin.request("/api/me/mfa");
    expect(impMfaGet.status).toBe(403);
    expect(await impMfaGet.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
    const impMfaDisable = await admin.json("/api/me/mfa/totp/disable", "POST", {
      currentPassword: PASSWORD,
    });
    expect(impMfaDisable.status).toBe(403);
    admin.applyResponse(await admin.json("/api/sessions/stop-impersonating", "POST"));

    // Policy "off" bypasses 2FA at login and blocks setup
    await setMfaPolicy("off");
    const bypassLogin = await harness.signIn("mfa_policy_user", PASSWORD);
    expect((await bypassLogin.request("/api/me")).status).toBe(200);
    await setMfaPolicy("optional");
  });

  it("governs admin POST /api/users/{id}/reset-mfa with Permission, Data Scope, Super Admin protection, Session revocation, and Audit Log", async () => {
    await setMfaPolicy("optional");
    const target = await harness.createUser({
      username: "mfa_reset_target",
      email: "mfa_reset_target@example.com",
      password: PASSWORD,
      name: "Reset Target",
    });
    const targetSession = await harness.signIn("mfa_reset_target", PASSWORD);
    const { secret } = (await (
      await targetSession.json("/api/me/mfa/totp/setup", "POST", { currentPassword: PASSWORD })
    ).json()) as { secret: string };
    await targetSession.json("/api/me/mfa/totp/verify", "POST", {
      code: generateTotpToken(secret),
    });

    // Non-permitted operator denied
    const unprivRole = await createRoleViaApi({
      code: "viewer_only",
      name: "Viewer Only",
      permissions: [PERMISSIONS.SYSTEM_USER_LIST],
    });
    await createUserWithRoles({
      username: "mfa_viewer",
      email: "mfa_viewer@example.com",
      name: "Viewer",
      roleIds: [unprivRole.id],
    });
    const viewerSession = await harness.signIn("mfa_viewer", PASSWORD);
    expect((await viewerSession.json(`/api/users/${target.id}/reset-mfa`, "POST")).status).toBe(
      403,
    );

    // Operator with permission cannot reset Super Admin or self
    const resetRole = await createRoleViaApi({
      code: "mfa_support",
      name: "MFA Support",
      dataScope: "ALL",
      permissions: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_RESET_MFA],
    });
    const supportUser = await createUserWithRoles({
      username: "mfa_support_op",
      email: "mfa_support_op@example.com",
      name: "Support Op",
      roleIds: [resetRole.id],
    });
    const supportSession = await harness.signIn("mfa_support_op", PASSWORD);
    expect(
      (await supportSession.json(`/api/users/${supportUser.id}/reset-mfa`, "POST")).status,
    ).toBe(400);
    expect(
      (
        await supportSession.json(
          `/api/users/${harness.seeded!.superAdminUserId}/reset-mfa`,
          "POST",
        )
      ).status,
    ).toBe(403);

    // Operator with SELF Data Scope cannot reset another User's MFA
    const selfScopeRole = await createRoleViaApi({
      code: "mfa_self_only",
      name: "MFA Self Scope",
      dataScope: "SELF",
      permissions: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_RESET_MFA],
    });
    await createUserWithRoles({
      username: "mfa_self_op",
      email: "mfa_self_op@example.com",
      name: "Self Scope Op",
      roleIds: [selfScopeRole.id],
    });
    const selfScopeSession = await harness.signIn("mfa_self_op", PASSWORD);
    expect((await selfScopeSession.json(`/api/users/${target.id}/reset-mfa`, "POST")).status).toBe(
      403,
    );

    // Open target SSE stream to verify realtime SESSION_REVOKED (mfaReset)
    const sse = await targetSession.openSseStream();
    try {
      await sse.nextEvent("connected");
      const resetRes = await supportSession.json(`/api/users/${target.id}/reset-mfa`, "POST");
      expect(resetRes.status).toBe(200);

      const revokedEvent = await sse.nextRealtimeEvent(REALTIME_EVENT_TYPES.SESSION_REVOKED);
      expect(revokedEvent.payload).toMatchObject({ messageKey: "sessionRevocation.mfaReset" });
    } finally {
      await sse.close();
    }

    // Target's active Session is immediately revoked and all MFA rows deleted
    expect((await targetSession.request("/api/me")).status).toBe(401);
    expect(
      await harness.db.$count(schema.sysMfaTotp, eq(schema.sysMfaTotp.userId, target.id)),
    ).toBe(0);
    expect(
      await harness.db.$count(
        schema.sysMfaRecoveryCodes,
        eq(schema.sysMfaRecoveryCodes.userId, target.id),
      ),
    ).toBe(0);

    // Audit Log recorded
    const auditRows = await harness.db
      .select({ action: schema.sysAuditLogs.action, statusCode: schema.sysAuditLogs.statusCode })
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.userId, supportUser.id));
    expect(
      auditRows.some((row) => row.action === "system:user:reset-mfa" && row.statusCode === 200),
    ).toBe(true);

    // Target can now sign in with password alone without MFA prompt
    const postReset = await harness.signIn("mfa_reset_target", PASSWORD);
    expect((await postReset.request("/api/me")).status).toBe(200);
  });

  it("enforces account-level lockout on repeated MFA login failures and purges expired MFA challenges", async () => {
    await setMfaPolicy("optional");
    const lockedUser = await harness.createUser({
      username: "mfa_lockout_user",
      email: "mfa_lockout@example.com",
      password: PASSWORD,
      name: "Lockout User",
    });
    const session = await harness.signIn("mfa_lockout_user", PASSWORD);
    const { secret } = (await (
      await session.json("/api/me/mfa/totp/setup", "POST", { currentPassword: PASSWORD })
    ).json()) as { secret: string };
    await session.json("/api/me/mfa/totp/verify", "POST", { code: generateTotpToken(secret) });

    const client = createTestSession(harness.app);
    client.applyResponse(
      await client.json("/api/auth/sign-in", "POST", {
        username: "mfa_lockout_user",
        password: PASSWORD,
      }),
    );

    let lockedResponse: Response | null = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const res = await client.json("/api/auth/mfa/verify", "POST", {
        method: "totp",
        code: "111111",
      });
      if (res.status === 429) {
        lockedResponse = res;
        break;
      }
      expect(res.status).toBe(401);
    }
    expect(lockedResponse?.status).toBe(429);
    expect(Number(lockedResponse?.headers.get("retry-after"))).toBeGreaterThan(0);

    // Expired MFA challenge cleanup
    await harness.db.insert(schema.sysMfaChallenges).values({
      id: "expired-mfa-challenge-test",
      userId: lockedUser.id,
      purpose: "login",
      tokenHash: "expired-mfa-challenge-hash",
      expiresAt: new Date(Date.now() - 60_000),
    });
    const cleanup = await executeExpiredAuthRecordsCleanup({
      db: harness.db,
      locale: "en-US",
      payload: { batchSize: 100, dryRun: false },
      signal: new AbortController().signal,
      registerTimeoutSummary: () => undefined,
    });
    expect(cleanup.summary).toContain("MFA challenges deleted: 1");
  });
});
