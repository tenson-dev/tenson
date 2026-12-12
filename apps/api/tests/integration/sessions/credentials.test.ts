import { createHmac } from "node:crypto";
import { createServer } from "node:http";

import { ERROR_CODES, type ErrorCode, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { REDIS_KEY_PREFIXES } from "../../../src/lib/redis-namespaces";
import {
  type ApiTestHarness,
  createApiTestHarness,
  extractCookieHeader,
  TEST_BASE_URL,
  TEST_SECRET,
} from "../../support/harness";

const USERNAME = "loginuser";
const PASSWORD = "Password123!";
const TRUSTED_ORIGIN = "https://admin.example.com";

function signIn(
  app: ApiTestHarness["app"],
  headers?: Record<string, string>,
  body = { username: USERNAME, password: PASSWORD },
) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  return app.request("/api/auth/sign-in", {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
}

async function expectError(response: Response, status: number, code: ErrorCode) {
  expect(response.status).toBe(status);
  expect(errorResponseSchema.parse(await response.json())).toMatchObject({
    code,
    requestId: response.headers.get("x-request-id"),
  });
  expect(response.headers.get("x-request-id")).toBeTruthy();
}

async function createLoginUser(harness: ApiTestHarness, username: string) {
  const { id } = await harness.createUser({
    username,
    email: `${username}@example.com`,
    password: PASSWORD,
    name: "Login Test",
  });
  return id;
}

function expectClearedSessionCookie(response: Response, secure = false) {
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(1);
  expect(cookies[0]).toMatch(secure ? /^__Host-sid=;/u : /^sid=;/u);
  expect(cookies[0]).toContain("Max-Age=0");
  expect(cookies[0]).toContain("Path=/");
  expect(cookies[0]).toContain("HttpOnly");
  expect(cookies[0]).toContain("SameSite=Lax");
  expect(cookies[0]?.includes("Secure")).toBe(secure);
}

describe("OpenAPI credential authentication", () => {
  let harness: ApiTestHarness;
  let userId: string;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      trustedOrigins: [TEST_BASE_URL, `${TRUSTED_ORIGIN}/`],
      rateLimit: { login: { windowMs: 60_000, max: 3 } },
    });
    userId = await createLoginUser(harness, USERNAME);
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("issues an HttpOnly Cookie and revokes its Session on idempotent sign-out", async () => {
    const { app, pool, redis } = harness;
    const response = await signIn(
      app,
      {
        origin: TRUSTED_ORIGIN,
        "sec-fetch-site": "same-origin",
        "user-agent": "LoginTest/1.0",
        "x-forwarded-for": "203.0.113.20, 127.0.0.1",
      },
      { username: "  LOGINUSER  ", password: PASSWORD },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId, username: USERNAME, name: "Login Test" });

    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^sid=[A-Za-z0-9_-]{43};/u);
    expect(cookies[0]).toContain("HttpOnly");
    expect(cookies[0]).toContain("SameSite=Lax");
    expect(cookies[0]).toContain("Path=/");
    expect(cookies[0]).not.toMatch(/Secure|Domain/u);
    const cookie = extractCookieHeader(response);
    const me = await app.request("/api/me", { headers: { cookie } });
    expect(me.status).toBe(200);
    const { sessionId } = (await me.json()) as { sessionId: string };
    const raw = cookie.slice("sid=".length);
    const tokenHash = createHmac("sha256", TEST_SECRET).update(`session:${raw}`).digest("hex");
    const { rows: sessions } = await pool.query<{ token_hash: string; lifetime: string }>(
      "SELECT token_hash, EXTRACT(EPOCH FROM expires_at - created_at) AS lifetime FROM sys_sessions WHERE id = $1",
      [sessionId],
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.token_hash).toBe(tokenHash);
    expect(Number(sessions[0]?.lifetime)).toBeCloseTo(7 * 24 * 60 * 60, 0);
    expect(await redis.keys("ba:*")).toEqual([]);

    const { rows: logs } = await pool.query("SELECT * FROM sys_login_logs WHERE ip = $1", [
      "203.0.113.20",
    ]);
    expect(logs).toMatchObject([
      {
        username: USERNAME,
        user_id: userId,
        status: "success",
        fail_reason: null,
        ip: "203.0.113.20",
        user_agent: "LoginTest/1.0",
      },
    ]);

    for (const sessionCookie of [cookie, cookie, null]) {
      const headers = new Headers({ origin: TRUSTED_ORIGIN });
      if (sessionCookie) headers.set("cookie", sessionCookie);
      const signedOut = await app.request("/api/auth/sign-out", {
        method: "POST",
        headers,
      });
      expect(signedOut.status).toBe(200);
      expect(await signedOut.json()).toEqual({ signedOut: true });
      expectClearedSessionCookie(signedOut);
    }

    expect(
      (await pool.query("SELECT id FROM sys_sessions WHERE id = $1", [sessionId])).rowCount,
    ).toBe(0);
    await expectError(
      await app.request("/api/me", { headers: { cookie } }),
      401,
      ERROR_CODES.UNAUTHORIZED,
    );
  });

  it("issues and clears the single host-only Secure Cookie for an HTTPS application", async () => {
    const { pool, db, redis, fieldCryptoKeyRing } = harness;
    const { app, close } = createAppWithRuntime({
      pool,
      db,
      redis,
      fieldCryptoKeyRing,
      authSecret: TEST_SECRET,
      appUrl: TRUSTED_ORIGIN,
      trustedOrigins: [TRUSTED_ORIGIN],
    });
    try {
      const response = await signIn(app, {
        origin: TRUSTED_ORIGIN,
        "x-forwarded-for": "203.0.113.24",
      });
      expect(response.status).toBe(200);
      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toMatch(/^__Host-sid=[A-Za-z0-9_-]{43};/u);
      expect(cookies[0]).toContain("Secure");
      expect(cookies[0]).toContain("HttpOnly");
      expect(cookies[0]).toContain("SameSite=Lax");
      expect(cookies[0]).toContain("Path=/");
      expect(cookies[0]).not.toContain("Domain");
      const cookie = extractCookieHeader(response);
      expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(200);

      const signedOut = await app.request("/api/auth/sign-out", {
        method: "POST",
        headers: { cookie, origin: TRUSTED_ORIGIN },
      });
      expect(signedOut.status).toBe(200);
      expectClearedSessionCookie(signedOut, true);
    } finally {
      await close();
    }
    expect((await harness.app.request("/api/health")).status).toBe(200);
  });

  it("rolls back the new Session when the successful Login Log fails", async () => {
    const { app, pool } = harness;
    const username = "loginlogrollback";
    const id = await createLoginUser(harness, username);
    await pool.query(`
      CREATE FUNCTION fail_login_log() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'test Login Log insert failure';
      END;
      $$;
      CREATE TRIGGER fail_login_log BEFORE INSERT ON sys_login_logs
        FOR EACH ROW WHEN (NEW.status = 'success') EXECUTE FUNCTION fail_login_log();
    `);
    try {
      const response = await signIn(
        app,
        { "x-forwarded-for": "203.0.113.22" },
        {
          username,
          password: PASSWORD,
        },
      );
      await expectError(response, 500, ERROR_CODES.INTERNAL_ERROR);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(
        (await pool.query("SELECT id FROM sys_sessions WHERE user_id = $1", [id])).rows,
      ).toEqual([]);
    } finally {
      await pool.query(`
        DROP TRIGGER fail_login_log ON sys_login_logs;
        DROP FUNCTION fail_login_log();
      `);
    }
  });

  it("keeps the Cookie and returns 503 when PostgreSQL cannot delete its Session", async () => {
    const { app, pool } = harness;
    const session = await harness.signIn(USERNAME, PASSWORD);
    await pool.query(`
      CREATE FUNCTION fail_sign_out() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'test Session deletion failure';
      END;
      $$;
      CREATE TRIGGER fail_sign_out BEFORE DELETE ON sys_sessions
        FOR EACH ROW EXECUTE FUNCTION fail_sign_out();
    `);
    try {
      const response = await session.json("/api/auth/sign-out", "POST", undefined, {
        origin: TEST_BASE_URL,
      });
      await expectError(response, 503, ERROR_CODES.SERVICE_UNAVAILABLE);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect((await app.request("/api/me", { headers: session.headers })).status).toBe(200);
    } finally {
      await pool.query(`
        DROP TRIGGER fail_sign_out ON sys_sessions;
        DROP FUNCTION fail_sign_out();
      `);
    }
  });

  it("rejects a password over the login length limit and records the failed attempt", async () => {
    const ip = "203.0.113.25";
    const response = await signIn(
      harness.app,
      { "x-forwarded-for": ip },
      {
        username: USERNAME,
        password: "X".repeat(129),
      },
    );
    expect(response.headers.getSetCookie()).toEqual([]);
    await expectError(response.clone(), 400, ERROR_CODES.BAD_REQUEST);
    expect(errorResponseSchema.parse(await response.json()).message).toBe("用户名或密码格式无效。");
    const { rows } = await harness.pool.query(
      "SELECT user_id, status, fail_reason FROM sys_login_logs WHERE ip = $1",
      [ip],
    );
    expect(rows).toEqual([
      { user_id: userId, status: "failure", fail_reason: "PASSWORD_TOO_LONG" },
    ]);
  });

  it("renews an active Session after 24 hours only once and caps it at 30 days from creation", async () => {
    const { app, pool } = harness;
    const response = await signIn(app, { "x-forwarded-for": "203.0.113.23" });
    expect(response.status).toBe(200);
    const cookie = extractCookieHeader(response);
    const read = () => app.request("/api/me", { headers: { cookie } });
    const me = await read();
    expect(me.status).toBe(200);
    const { sessionId } = (await me.json()) as { sessionId: string };

    const {
      rows: [original],
    } = await pool.query<{ expires_at: Date; updated_at: Date }>(
      `UPDATE sys_sessions
       SET created_at = date_trunc('milliseconds', now()) - INTERVAL '23 hours',
           updated_at = date_trunc('milliseconds', now()) - INTERVAL '23 hours',
           expires_at = date_trunc('milliseconds', now()) + INTERVAL '6 days 1 hour'
       WHERE id = $1
       RETURNING expires_at, updated_at`,
      [sessionId],
    );
    expect((await read()).headers.getSetCookie()).toEqual([]);
    const {
      rows: [before],
    } = await pool.query<{ expires_at: Date; updated_at: Date }>(
      "SELECT expires_at, updated_at FROM sys_sessions WHERE id = $1",
      [sessionId],
    );
    expect(before).toMatchObject({
      expires_at: original!.expires_at,
      updated_at: original!.updated_at,
    });

    // Credential rotation updates the record without extending its existing expiry.
    const {
      rows: [rotation],
    } = await pool.query<{ created_at: Date }>(
      `UPDATE sys_sessions
       SET created_at = date_trunc('milliseconds', now()) - INTERVAL '29 days',
           updated_at = date_trunc('milliseconds', now()),
           expires_at = date_trunc('milliseconds', now()) + INTERVAL '12 hours'
       WHERE id = $1
       RETURNING created_at`,
      [sessionId],
    );
    const reads = await Promise.all([read(), read()]);
    expect(reads.map((item) => item.status)).toEqual([200, 200]);
    const renewedCookies = reads.flatMap((item) => item.headers.getSetCookie());
    expect(renewedCookies).toHaveLength(1);
    const seconds = Number(renewedCookies[0]?.match(/Max-Age=(\d+)/u)?.[1]);
    expect(seconds).toBeGreaterThan(86_390);
    expect(seconds).toBeLessThanOrEqual(86_400);
    const {
      rows: [renewed],
    } = await pool.query<{ expires_at: Date }>(
      "SELECT expires_at FROM sys_sessions WHERE id = $1",
      [sessionId],
    );
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    expect(renewed!.expires_at.getTime()).toBe(rotation!.created_at.getTime() + thirtyDaysMs);

    await pool.query(
      "UPDATE sys_sessions SET created_at = now() - INTERVAL '31 days' WHERE id = $1",
      [sessionId],
    );
    const expired = await read();
    await expectError(expired, 401, ERROR_CODES.UNAUTHORIZED);
    expect(expired.headers.getSetCookie()).toEqual([]);

    await pool.query(
      `UPDATE sys_sessions SET created_at = now() - INTERVAL '8 days',
                               expires_at = now() - INTERVAL '1 second'
       WHERE id = $1`,
      [sessionId],
    );
    const idleExpired = await read();
    await expectError(idleExpired, 401, ERROR_CODES.UNAUTHORIZED);
    expect(idleExpired.headers.getSetCookie()).toEqual([]);
  });

  it("denies requests from untrusted Origins and cross-site requests without an Origin", async () => {
    const { app } = harness;
    const signedIn = await signIn(app, { "x-forwarded-for": "203.0.113.21" });
    expect(signedIn.status).toBe(200);
    const cookie = extractCookieHeader(signedIn);

    const untrustedHeaders: Record<string, string>[] = [
      { origin: "https://untrusted.example.com", "sec-fetch-site": "same-site" },
      { origin: "null", "sec-fetch-site": "same-origin" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
    ];
    for (const headers of untrustedHeaders) {
      await expectError(await signIn(app, headers), 403, ERROR_CODES.FORBIDDEN);
      await expectError(
        await app.request("/api/auth/sign-out", {
          method: "POST",
          headers: { ...headers, cookie },
        }),
        403,
        ERROR_CODES.FORBIDDEN,
      );
    }
    expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(200);
  });

  it("rejects invalid JSON, invalid usernames and extra credential fields", async () => {
    const { app } = harness;
    for (const [index, input] of [
      { contentType: "application/json", body: "{" },
      {
        contentType: "application/json",
        body: JSON.stringify({
          username: USERNAME,
          password: PASSWORD,
          email: "other@example.com",
        }),
      },
      {
        contentType: "application/json",
        body: JSON.stringify({ username: " ", password: PASSWORD }),
      },
      {
        contentType: "application/json",
        body: JSON.stringify({ username: USERNAME.repeat(5), password: PASSWORD }),
      },
      {
        contentType: "application/json",
        body: JSON.stringify({ username: "login\u0000user", password: PASSWORD }),
      },
      {
        contentType: "text/plain",
        body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
      },
    ].entries()) {
      const response = await app.request("/api/auth/sign-in", {
        method: "POST",
        headers: {
          "content-type": input.contentType,
          "x-forwarded-for": `203.0.113.${30 + index}`,
        },
        body: input.body,
      });
      await expectError(response, 400, ERROR_CODES.BAD_REQUEST);
      expect(response.headers.getSetCookie()).toEqual([]);
    }
  });

  it("records failed credentials and disabled Users with the actual submitted username and matched User", async () => {
    const { app, pool } = harness;
    const disabledUserId = await createLoginUser(harness, "disableduser");
    await pool.query("UPDATE sys_users SET banned = true WHERE id = $1", [disabledUserId]);

    const attempts = [
      {
        username: "LOGINUSER",
        password: "WrongPassword",
        status: 401,
        code: ERROR_CODES.UNAUTHORIZED,
      },
      { username: "unknownuser", password: PASSWORD, status: 401, code: ERROR_CODES.UNAUTHORIZED },
      { username: "disableduser", password: PASSWORD, status: 403, code: ERROR_CODES.FORBIDDEN },
    ];
    for (const attempt of attempts) {
      await expectError(
        await signIn(
          app,
          { "x-forwarded-for": "203.0.113.42, 127.0.0.1", "user-agent": "LoginTest/Failure" },
          { username: attempt.username, password: attempt.password },
        ),
        attempt.status,
        attempt.code,
      );
    }
    const { rows } = await pool.query(
      "SELECT username, user_id, status, fail_reason, ip, user_agent FROM sys_login_logs WHERE ip = $1 ORDER BY id",
      ["203.0.113.42"],
    );
    expect(rows).toEqual(
      [
        { username: "LOGINUSER", user_id: userId, fail_reason: "INVALID_USERNAME_OR_PASSWORD" },
        { username: "unknownuser", user_id: null, fail_reason: "INVALID_USERNAME_OR_PASSWORD" },
        { username: "disableduser", user_id: disabledUserId, fail_reason: "BANNED_USER" },
      ].map((row) => ({
        ...row,
        status: "failure",
        ip: "203.0.113.42",
        user_agent: "LoginTest/Failure",
      })),
    );
  });

  it("limits credential attempts per IP and reports the retry window", async () => {
    const { app } = harness;
    const headers = { "x-forwarded-for": "203.0.113.50" };
    const badCredentials = { username: USERNAME, password: "WrongPassword" };
    for (let attempt = 0; attempt < 3; attempt++) {
      await expectError(await signIn(app, headers, badCredentials), 401, ERROR_CODES.UNAUTHORIZED);
    }
    const blocked = await signIn(app, headers, badCredentials);
    await expectError(blocked, 429, ERROR_CODES.RATE_LIMITED);
    expect(blocked.headers.get("RateLimit-Limit")).toBe("3");
    expect(blocked.headers.get("RateLimit-Remaining")).toBe("0");
    const reset = Number(blocked.headers.get("RateLimit-Reset"));
    expect(reset).toBeGreaterThan(0);
    expect(reset).toBeLessThanOrEqual(60);
    expect(blocked.headers.get("Retry-After")).toBe(String(reset));
    expect((await signIn(app, { "x-forwarded-for": "203.0.113.51" })).status).toBe(200);
  });

  it("rejects sign-in when its Redis rate-limit counter cannot be incremented", async () => {
    const { app, pool, redis } = harness;
    const username = "limitcounteruser";
    const loginUserId = await createLoginUser(harness, username);
    const ip = "203.0.113.52";
    await redis.set(`${REDIS_KEY_PREFIXES.rateLimit}login:ip:${ip}`, "not-an-integer", "EX", 60);

    const response = await signIn(app, { "x-forwarded-for": ip }, { username, password: PASSWORD });
    await expectError(response, 503, ERROR_CODES.SERVICE_UNAVAILABLE);
    expect(response.headers.getSetCookie()).toEqual([]);
    const sessions = await pool.query("SELECT id FROM sys_sessions WHERE user_id = $1", [
      loginUserId,
    ]);
    expect(sessions.rows).toEqual([]);
  });

  it("verifies Turnstile before authenticating and records rejected challenges", async () => {
    const requests: URLSearchParams[] = [];
    const verifier = createServer((req, res) => {
      let encoded = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => (encoded += chunk));
      req.on("end", () => {
        const body = new URLSearchParams(encoded);
        requests.push(body);
        if (body.get("response") === "timeout") return;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: body.get("response") === "valid" }));
      });
    });
    await new Promise<void>((resolve) => verifier.listen(0, "127.0.0.1", resolve));
    let captchaHarness: ApiTestHarness | undefined;
    try {
      const address = verifier.address();
      if (!address || typeof address === "string") throw new Error("Missing verifier port");
      captchaHarness = await createApiTestHarness({
        captcha: {
          provider: "cloudflare-turnstile",
          secretKey: "turnstile-test-secret",
          siteVerifyURLOverride: `http://127.0.0.1:${address.port}/siteverify`,
        },
      });
      const { app, pool } = captchaHarness;
      const captchaUserId = await createLoginUser(captchaHarness, USERNAME);
      const headers = {
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.60, 127.0.0.1",
        "user-agent": "LoginTest/Turnstile",
      };
      for (const token of [undefined, "invalid", "timeout"]) {
        const response = await signIn(
          app,
          token ? { ...headers, "x-captcha-response": token } : headers,
        );
        await expectError(response, 400, ERROR_CODES.BAD_REQUEST);
        expect(response.headers.getSetCookie()).toEqual([]);
      }
      const incomplete = await signIn(app, headers, { username: USERNAME, password: "" });
      await expectError(incomplete, 400, ERROR_CODES.BAD_REQUEST);
      expect(incomplete.headers.getSetCookie()).toEqual([]);
      expect((await pool.query("SELECT id FROM sys_sessions")).rows).toEqual([]);

      const passed = await signIn(app, { ...headers, "x-captcha-response": "valid" });
      expect(passed.status).toBe(200);
      expect(requests.map((body) => Object.fromEntries(body))).toEqual(
        ["invalid", "timeout", "valid"].map((token) => ({
          secret: "turnstile-test-secret",
          response: token,
          remoteip: "203.0.113.60",
        })),
      );
      const { rows } = await pool.query(
        "SELECT username, user_id, status, fail_reason, ip, user_agent FROM sys_login_logs WHERE status = 'failure' ORDER BY id",
      );
      expect(rows).toEqual(
        [
          "CAPTCHA_REQUIRED",
          "CAPTCHA_VERIFICATION_FAILED",
          "CAPTCHA_VERIFICATION_FAILED",
          "CAPTCHA_REQUIRED",
        ].map((reason) => ({
          username: USERNAME,
          user_id: captchaUserId,
          status: "failure",
          fail_reason: reason,
          ip: "203.0.113.60",
          user_agent: "LoginTest/Turnstile",
        })),
      );
    } finally {
      verifier.closeAllConnections();
      await Promise.all([
        captchaHarness?.dispose(),
        new Promise<void>((resolve) => verifier.close(() => resolve())),
      ]);
    }
  });

  it("fails initialization for the reserved ALTCHA provider", async () => {
    await expect(
      createApiTestHarness({ captcha: { provider: "altcha", hmacKey: "reserved-hmac-key" } }),
    ).rejects.toThrow(/ALTCHA/);
  });
});
