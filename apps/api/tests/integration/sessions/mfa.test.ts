import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { createFieldCryptoKeyRing, decryptField, schema } from "@workspace/db";
import { ERROR_CODES, PERMISSIONS, REALTIME_EVENT_TYPES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { executeExpiredAuthRecordsCleanup } from "../../../src/modules/sessions/cleanup";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  TEST_SECRET,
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

  it("never stores no-store MFA credential responses in Redis idempotency cache", async () => {
    await setMfaPolicy("optional");
    await harness.createUser({
      username: "mfa_idem_user",
      email: "mfa_idem@example.com",
      password: PASSWORD,
      name: "Idem User",
    });
    const session = await harness.signIn("mfa_idem_user", PASSWORD);

    // 1. TOTP setup with Idempotency-Key (mirrors Admin useApiAction)
    const setupKey = "mfa-idem-totp-setup-1";
    const setupRes = await session.json(
      "/api/me/mfa/totp/setup",
      "POST",
      { currentPassword: PASSWORD },
      { "Idempotency-Key": setupKey },
    );
    expect(setupRes.status).toBe(200);
    expect(setupRes.headers.get("cache-control")).toBe("no-store");
    const setupBody = (await setupRes.json()) as { secret: string };

    // 2. TOTP verify (first-time recovery codes) with Idempotency-Key
    const verifyKey = "mfa-idem-totp-verify-1";
    const verifyRes = await session.json(
      "/api/me/mfa/totp/verify",
      "POST",
      { code: generateTotpToken(setupBody.secret) },
      { "Idempotency-Key": verifyKey },
    );
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.headers.get("cache-control")).toBe("no-store");
    const verifyBody = (await verifyRes.json()) as { recoveryCodes?: string[] };
    expect(verifyBody.recoveryCodes?.length).toBe(10);

    // 3. Recovery code regeneration with Idempotency-Key
    const regenKey = "mfa-idem-regen-1";
    const regenRes = await session.json(
      "/api/me/mfa/recovery-codes/regenerate",
      "POST",
      { currentPassword: PASSWORD },
      { "Idempotency-Key": regenKey },
    );
    expect(regenRes.status).toBe(200);
    expect(regenRes.headers.get("cache-control")).toBe("no-store");
    const regenBody = (await regenRes.json()) as { recoveryCodes: string[] };

    // 4. First Passkey registration (when no TOTP) with Idempotency-Key
    await harness.createUser({
      username: "mfa_idem_passkey",
      email: "mfa_idem_pk@example.com",
      password: PASSWORD,
      name: "Idem Passkey",
    });
    const pkSession = await harness.signIn("mfa_idem_passkey", PASSWORD);
    const pkOptsRes = await pkSession.json(
      "/api/me/mfa/webauthn/register/options",
      "POST",
      { currentPassword: PASSWORD },
      { "Idempotency-Key": "mfa-idem-pk-opts-1" },
    );
    expect(pkOptsRes.status).toBe(200);
    const pkOpts = (await pkOptsRes.json()) as {
      challengeId: string;
      options: { challenge: string };
    };
    const passkey = createSoftwarePasskey(RP_ID, TEST_BASE_URL);
    const pkVerifyRes = await pkSession.json(
      "/api/me/mfa/webauthn/register/verify",
      "POST",
      {
        challengeId: pkOpts.challengeId,
        name: "Laptop Key",
        response: passkey.createRegistrationResponse(pkOpts.options.challenge),
      },
      { "Idempotency-Key": "mfa-idem-pk-verify-1" },
    );
    expect(pkVerifyRes.status).toBe(200);
    expect(pkVerifyRes.headers.get("cache-control")).toBe("no-store");
    const pkVerifyBody = (await pkVerifyRes.json()) as { recoveryCodes?: string[] };
    expect(pkVerifyBody.recoveryCodes?.length).toBe(10);

    // Inspect all Redis idempotency keys: zero credential plaintext may exist in Redis
    const idemKeys = await harness.redis.keys("*idem*");
    const values = idemKeys.length > 0 ? await harness.redis.mget(...idemKeys) : [];
    const serialized = values.filter(Boolean).join("\n");
    expect(serialized).not.toContain(setupBody.secret);
    for (const code of [
      ...(verifyBody.recoveryCodes ?? []),
      ...regenBody.recoveryCodes,
      ...(pkVerifyBody.recoveryCodes ?? []),
    ]) {
      expect(serialized).not.toContain(code);
    }
  });

  it("invalidates pending MFA login challenges on self-password-change and admin password reset", async () => {
    await setMfaPolicy("optional");
    const user = await harness.createUser({
      username: "mfa_pwd_inval",
      email: "mfa_pwd_inval@example.com",
      password: PASSWORD,
      name: "Pwd Invalidate",
    });
    const activeSession = await harness.signIn("mfa_pwd_inval", PASSWORD);
    const { secret } = (await (
      await activeSession.json("/api/me/mfa/totp/setup", "POST", { currentPassword: PASSWORD })
    ).json()) as { secret: string };
    await activeSession.json("/api/me/mfa/totp/verify", "POST", {
      code: generateTotpToken(secret),
    });

    // 1. Self password change invalidates pending MFA login challenge
    const pendingClient1 = createTestSession(harness.app);
    const signIn1 = pendingClient1.applyResponse(
      await pendingClient1.json("/api/auth/sign-in", "POST", {
        username: "mfa_pwd_inval",
        password: PASSWORD,
      }),
    );
    expect(signIn1.status).toBe(200);
    expect(await signIn1.json()).toMatchObject({ mfaRequired: true });

    const newPassword = "NewPassword123!";
    const changeRes = await activeSession.json("/api/me/password", "POST", {
      currentPassword: PASSWORD,
      newPassword,
      revokeOtherSessions: false,
    });
    expect(changeRes.status).toBe(200);

    const staleVerify1 = await pendingClient1.json("/api/auth/mfa/verify", "POST", {
      method: "totp",
      code: generateTotpToken(secret),
    });
    expect(staleVerify1.status).toBe(401);

    // 2. Admin password reset invalidates pending MFA login challenge
    const pendingClient2 = createTestSession(harness.app);
    const signIn2 = pendingClient2.applyResponse(
      await pendingClient2.json("/api/auth/sign-in", "POST", {
        username: "mfa_pwd_inval",
        password: newPassword,
      }),
    );
    expect(signIn2.status).toBe(200);
    expect(await signIn2.json()).toMatchObject({ mfaRequired: true });

    const admin = await signInAsAdmin();
    const adminResetRes = await admin.json(`/api/users/${user.id}/reset-password`, "POST", {
      newPassword: "ResetPassword123!",
      mustChangePassword: false,
    });
    expect(adminResetRes.status).toBe(200);

    const staleVerify2 = await pendingClient2.json("/api/auth/mfa/verify", "POST", {
      method: "totp",
      code: generateTotpToken(secret, 1),
    });
    expect(staleVerify2.status).toBe(401);
  });

  it("matches digit-leading and mixed-case Role codes in required_roles policy and enforces required_all", async () => {
    const digitRole = await createRoleViaApi({
      code: "01_Finance",
      name: "01 Finance",
      permissions: [],
    });
    await createUserWithRoles({
      username: "mfa_digit_role_user",
      email: "mfa_digit_role@example.com",
      name: "Digit Role User",
      roleIds: [digitRole.id],
    });
    await harness.createUser({
      username: "mfa_no_role_user",
      email: "mfa_no_role@example.com",
      password: PASSWORD,
      name: "No Role User",
    });

    // Save with uppercase & digit-leading role code -> should succeed and normalize to lowercase
    const admin = await signInAsAdmin();
    const saveRes = await admin.json("/api/settings/security", "PATCH", {
      "sys.security.mfaPolicy": "required_roles",
      "sys.security.mfaRequiredRoles": "01_FINANCE, 02_AUDIT",
    });
    expect(saveRes.status).toBe(200);

    const settingsRes = await admin.request("/api/settings");
    expect(settingsRes.status).toBe(200);
    const settingsJson = (await settingsRes.json()) as {
      groups: Array<{ id: string; items: Array<{ key: string; value: unknown }> }>;
    };
    const savedRoles = settingsJson.groups
      .find((g) => g.id === "security")
      ?.items.find((i) => i.key === "sys.security.mfaRequiredRoles")?.value;
    expect(savedRoles).toBe("01_finance,02_audit");

    const digitSession = await harness.signIn("mfa_digit_role_user", PASSWORD);
    const digitMe = await digitSession.request("/api/me");
    expect(digitMe.status).toBe(403);
    expect(await digitMe.json()).toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
      messageKey: "errors.mfaSetupRequired",
    });
    expect(await (await digitSession.request("/api/me/mfa")).json()).toMatchObject({
      policy: "required_roles",
      mfaRequired: true,
      mfaEnabled: false,
    });

    // required_all forces even a User without any Roles into mfaSetupRequired
    await setMfaPolicy("required_all");
    const noRoleSession = await harness.signIn("mfa_no_role_user", PASSWORD);
    const noRoleMe = await noRoleSession.request("/api/me");
    expect(noRoleMe.status).toBe(403);
    expect(await noRoleMe.json()).toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
      messageKey: "errors.mfaSetupRequired",
    });
    expect(await (await noRoleSession.request("/api/me/mfa")).json()).toMatchObject({
      policy: "required_all",
      mfaRequired: true,
      mfaEnabled: false,
    });

    // Reset policy back via DB (since required_all also requires MFA for admin without a factor)
    await harness.db
      .update(schema.sysConfigs)
      .set({ configValue: "optional" })
      .where(eq(schema.sysConfigs.configKey, "sys.security.mfaPolicy"));
    await harness.redis.flushdb();
  });

  it("rotates mixed phone and TOTP secrets across batches with legacy mixed-case User IDs so retiring the old key preserves TOTP login", async () => {
    const AES_V1 = "11".repeat(32);
    const AES_V2 = "22".repeat(32);
    const INDEX_V1 = "33".repeat(32);
    const INDEX_V2 = "44".repeat(32);

    const rotHarness = await createApiTestHarness({
      seed: true,
      fieldCryptoKeyRing: createFieldCryptoKeyRing({
        primaryVersion: "v1",
        primaryKeyHex: AES_V1,
        blindIndexVersion: "v1",
        blindIndexKeyHex: INDEX_V1,
      }),
    });

    try {
      const admin = await rotHarness.signIn(rotHarness.seeded!.superAdminUsername, "Admin123!");
      const legacyIds = [
        "a1LegacyId001",
        "B2LegacyId002",
        "c3LegacyId003",
        "D4LegacyId004",
        "z5LegacyId005",
      ] as const;
      const totpUsers: Array<{ id: string; username: string; secret: string }> = [];

      for (const [idx, legacyId] of legacyIds.entries()) {
        const username = `mfa_rot_${idx}`;
        const hasPhone = idx % 2 === 0;
        const hasTotp = idx !== 2;
        const createRes = await admin.json("/api/users", "POST", {
          username,
          name: `Rotate ${idx}`,
          email: `${username}@example.com`,
          password: PASSWORD,
          deptId: rotHarness.seeded!.rootDepartment.id,
          roleIds: [],
        });
        expect(createRes.status).toBe(201);
        const { id: originalId } = (await createRes.json()) as { id: string };

        const [userRow] = await rotHarness.db
          .select()
          .from(schema.sysUsers)
          .where(eq(schema.sysUsers.id, originalId));
        expect(userRow).toBeDefined();
        await rotHarness.db.insert(schema.sysUsers).values({
          ...userRow!,
          id: legacyId,
          username: `${username}_legacy`,
          email: `${username}_legacy@example.com`,
          phoneEncrypted: null,
          phoneHash: null,
        });
        await rotHarness.db.delete(schema.sysUsers).where(eq(schema.sysUsers.id, originalId));
        await rotHarness.db
          .update(schema.sysUsers)
          .set({ username, email: `${username}@example.com` })
          .where(eq(schema.sysUsers.id, legacyId));

        if (hasPhone) {
          const patchPhone = await admin.json(`/api/users/${legacyId}`, "PATCH", {
            phone: `+861380000000${idx}`,
          });
          expect(patchPhone.status).toBe(200);
        }

        if (hasTotp) {
          const session = await rotHarness.signIn(username, PASSWORD);
          const { secret } = (await (
            await session.json("/api/me/mfa/totp/setup", "POST", { currentPassword: PASSWORD })
          ).json()) as { secret: string };
          expect(
            (
              await session.json("/api/me/mfa/totp/verify", "POST", {
                code: generateTotpToken(secret),
              })
            ).status,
          ).toBe(200);
          totpUsers.push({ id: legacyId, username, secret });
        }
      }

      const runReencrypt = async (...args: string[]) => {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ["--import", "tsx", "src/scripts/reencrypt-fields.ts", ...args],
          {
            env: {
              ...process.env,
              NODE_ENV: "test",
              DATABASE_URL: rotHarness.databaseUrl,
              FIELD_ENCRYPTION_KEY: AES_V2,
              FIELD_ENCRYPTION_KEY_VERSION: "v2",
              FIELD_ENCRYPTION_LEGACY_KEYS: `v1:${AES_V1}`,
              BLIND_INDEX_KEY: INDEX_V2,
              BLIND_INDEX_KEY_VERSION: "v2",
              BLIND_INDEX_BITS: "16",
              BLIND_INDEX_SECONDARY_KEY: `v1:16:${INDEX_V1}`,
              FIELD_CRYPTO_ALLOW_LEGACY_FORMATS: "true",
            },
          },
        );
        return stdout
          .trim()
          .split("\n")
          .map(
            (line) => JSON.parse(line) as { scanned: number; changed: number; complete: boolean },
          );
      };

      const dryBefore = await runReencrypt("--dry-run", "--batch-size", "2");
      expect(dryBefore.at(-1)).toMatchObject({ scanned: 5, changed: 5, complete: true });

      const rotated = await runReencrypt("--batch-size", "2");
      expect(rotated.at(-1)).toMatchObject({ scanned: 5, changed: 5, complete: true });

      const totpAfter = await rotHarness.db
        .select({ secretEncrypted: schema.sysMfaTotp.secretEncrypted })
        .from(schema.sysMfaTotp);
      expect(totpAfter).toHaveLength(totpUsers.length);
      expect(totpAfter.every((row) => row.secretEncrypted.startsWith("v2:aad1:"))).toBe(true);

      const phonesAfter = await rotHarness.db
        .select({ phoneEncrypted: schema.sysUsers.phoneEncrypted })
        .from(schema.sysUsers);
      const nonNullPhones = phonesAfter.map((r) => r.phoneEncrypted).filter(Boolean);
      expect(nonNullPhones).toHaveLength(3);
      expect(nonNullPhones.every((p) => p!.startsWith("v2:aad1:"))).toBe(true);

      const dryAfter = await runReencrypt("--dry-run", "--batch-size", "2");
      expect(dryAfter.at(-1)).toMatchObject({ scanned: 5, changed: 0, complete: true });

      const retiredApp = createAppWithRuntime({
        pool: rotHarness.pool,
        db: rotHarness.db,
        redis: rotHarness.redis,
        authSecret: TEST_SECRET,
        appUrl: TEST_BASE_URL,
        trustedOrigins: [TEST_BASE_URL],
        fieldCryptoKeyRing: createFieldCryptoKeyRing({
          primaryVersion: "v2",
          primaryKeyHex: AES_V2,
          blindIndexVersion: "v2",
          blindIndexKeyHex: INDEX_V2,
          allowLegacyFormats: false,
        }),
      });
      try {
        for (const { username, secret } of totpUsers) {
          const retiredClient = createTestSession(retiredApp.app);
          const signInRes = retiredClient.applyResponse(
            await retiredClient.json("/api/auth/sign-in", "POST", {
              username,
              password: PASSWORD,
            }),
          );
          expect(signInRes.status).toBe(200);
          expect(await signInRes.json()).toMatchObject({ mfaRequired: true });

          const verifyRes = retiredClient.applyResponse(
            await retiredClient.json("/api/auth/mfa/verify", "POST", {
              method: "totp",
              code: generateTotpToken(secret, 1),
            }),
          );
          expect(verifyRes.status).toBe(200);
          expect((await retiredClient.request("/api/me")).status).toBe(200);
        }
      } finally {
        await retiredApp.runtime.close();
      }
    } finally {
      await rotHarness.dispose();
    }
  }, 60_000);
});
