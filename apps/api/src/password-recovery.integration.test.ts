import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { schema } from "@workspace/db";
import { REALTIME_EVENT_TYPES, REDACTED_VALUE } from "@workspace/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createMailNotificationAdapter,
  type MailMessage,
  type StructuredNotificationLogEntry,
} from "./lib/mail";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
} from "./test-utils/harness";

describe("邮件重置密码", () => {
  const messages: MailMessage[] = [];
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      rateLimit: { passwordRecovery: { windowMs: 60_000, max: 20 } },
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message: MailMessage) {
          messages.push(message);
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("统一响应申请，并发提交时只消费一次凭证且退出所有既有 Session", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const email = "recovery_user@example.com";
    const created = await admin.json("/api/users", "POST", {
      username: "recovery_user",
      email,
      name: "找回密码用户",
      password: "Previous123!",
      deptId: harness.seeded!.rootDepartment.id,
    });
    expect(created.status).toBe(201);
    const { id: userId } = (await created.json()) as { id: string };
    const oldSession = await harness.signIn("recovery_user", "Previous123!");
    const otherSession = await harness.signIn("recovery_user", "Previous123!");
    const anonymous = createTestSession(harness.app);
    const path = "/api/auth/forgot-password";
    expect(
      (await anonymous.json(path, "POST", { email }, { origin: "https://untrusted.example" }))
        .status,
    ).toBe(403);
    const missing = await anonymous.json(path, "POST", { email: "missing@example.com" });
    expect(missing.status).toBe(200);
    expect(messages).toHaveLength(0);
    const requested = await anonymous.json(path, "POST", { email }, { host: "untrusted.example" });
    expect(requested.status).toBe(200);
    expect(await requested.json()).toEqual(await missing.json());
    expect(messages).toHaveLength(1);
    expect(messages[0]?.to).toEqual([email]);
    const applicationLogs = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "auth:password:request-reset"));
    expect(applicationLogs).toHaveLength(2);
    for (const log of applicationLogs) {
      expect(log).toMatchObject({
        userId: null,
        payload: { request: { email: REDACTED_VALUE }, meta: { accepted: true } },
      });
      expect(JSON.stringify(log.payload)).not.toContain(email);
      expect(JSON.stringify(log.payload)).not.toContain("missing@example.com");
    }
    const link = new URL(messages[0]!.text.match(/https?:\/\/\S+/u)![0]);
    expect(link.origin).toBe(TEST_BASE_URL);
    expect(link.pathname).toBe("/reset-password");
    const token = new URLSearchParams(link.hash.slice(1)).get("token");
    expect(token).toBeTruthy();

    const reset = () =>
      anonymous.json("/api/auth/reset-password", "POST", {
        token,
        newPassword: "Recovered123!",
      });
    expect(
      (
        await anonymous.json(
          "/api/auth/reset-password",
          "POST",
          { token, newPassword: "Recovered123!" },
          { origin: "https://untrusted.example" },
        )
      ).status,
    ).toBe(403);
    const stream = await oldSession.openSseStream();
    try {
      const attempts = await Promise.all([reset(), reset()]);
      expect(attempts.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 400]);
      await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.SESSION_REVOKED);
      expect((await oldSession.request("/api/me")).status).toBe(401);
      expect((await otherSession.request("/api/me")).status).toBe(401);
      const oldPassword = await anonymous.json("/api/auth/sign-in", "POST", {
        username: "recovery_user",
        password: "Previous123!",
      });
      expect(oldPassword.status).toBe(401);
      await harness.signIn("recovery_user", "Recovered123!");
    } finally {
      await stream.close();
    }
    const [audit] = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(
        and(
          eq(schema.sysAuditLogs.userId, userId),
          eq(schema.sysAuditLogs.action, "auth:password:reset"),
          eq(schema.sysAuditLogs.statusCode, 200),
        ),
      );
    expect(audit?.payload).toMatchObject({
      request: { token: REDACTED_VALUE, newPassword: REDACTED_VALUE },
      meta: { allSessionsRevoked: true },
    });
  });

  it("uses each request's Locale and Time Zone for reset mail", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    await Promise.all(
      [
        ["mail_zh", "zh-CN", "Asia/Shanghai", "TanStack Admin 密码重置", "链接在"],
        [
          "mail_en",
          "en-US",
          "America/New_York",
          "Reset your TanStack Admin password",
          "The link expires at",
        ],
        ["mail_ja", "ja-JP", "Asia/Tokyo", "TanStack Admin のパスワード再設定", "リンクの有効期限"],
      ].map(async ([username, locale, timezone, subject, expiry]) => {
        const email = username + "@example.com";
        const created = await admin.json("/api/users", "POST", {
          username,
          email,
          name: username,
          password: "Previous123!",
          deptId: harness.seeded!.rootDepartment.id,
        });
        expect(created.status).toBe(201);
        const request = await createTestSession(harness.app).json(
          "/api/auth/forgot-password",
          "POST",
          { email },
          { "Accept-Language": locale!, "X-Timezone": timezone! },
        );
        expect(request.status).toBe(200);
        const mail = messages.find((candidate) => candidate.to.includes(email));
        expect(mail?.subject).toBe(subject);
        expect(mail?.text).toContain(expiry);
        expect(mail?.text).toContain(timezone);
        expect(mail?.text).toMatch(/\/reset-password#token=/);
      }),
    );
  });

  it("不向已停用用户发送链接，已过期的凭证无法改密", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const email = "expired_recovery@example.com";
    const created = await admin.json("/api/users", "POST", {
      username: "expired_recovery",
      email,
      name: "停用用户",
      password: "Original123!",
      deptId: harness.seeded!.rootDepartment.id,
    });
    expect(created.status).toBe(201);
    const { id: userId } = (await created.json()) as { id: string };
    const anonymous = createTestSession(harness.app);
    const path = "/api/auth/forgot-password";
    expect(
      (await anonymous.json("/api/auth/request-password-reset", "POST", { email })).status,
    ).toBe(404);
    const count = messages.length;
    const issued = await anonymous.json(path, "POST", { email });
    expect(issued.status).toBe(200);
    expect(messages).toHaveLength(count + 1);
    const url = new URL(messages.at(-1)!.text.match(/https?:\/\/\S+/u)![0]);
    const token = new URLSearchParams(url.hash.slice(1)).get("token");

    await harness.db
      .update(schema.verification)
      .set({ expiresAt: new Date(0) })
      .where(eq(schema.verification.value, userId));
    expect(
      (
        await anonymous.json("/api/auth/reset-password", "POST", {
          token,
          newPassword: "Rejected123!",
        })
      ).status,
    ).toBe(400);
    await harness.signIn("expired_recovery", "Original123!");

    expect((await admin.json(`/api/users/${userId}/status`, "POST", { banned: true })).status).toBe(
      200,
    );
    const disabled = await anonymous.json(path, "POST", { email });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toEqual(await issued.json());
    expect(messages).toHaveLength(count + 1);
  });

  it("启用 CAPTCHA 时必须验证，未配置邮件服务时只写脱敏日志", async () => {
    const turnstile = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"success":true}');
    });
    await new Promise<void>((resolve) => turnstile.listen(0, "127.0.0.1", resolve));
    const { port } = turnstile.address() as AddressInfo;
    const log: StructuredNotificationLogEntry[] = [];
    try {
      const protectedHarness = await createApiTestHarness({
        seed: true,
        captcha: {
          provider: "cloudflare-turnstile",
          secretKey: "test",
          siteVerifyURLOverride: `http://127.0.0.1:${port}`,
        },
        rateLimit: { passwordRecovery: { windowMs: 60_000, max: 2 } },
        mail: createMailNotificationAdapter(
          { provider: "none", from: "" },
          { logger: (entry) => log.push(entry) },
        ),
      });
      try {
        const [user] = await protectedHarness.db
          .select({ email: schema.user.email })
          .from(schema.user)
          .where(eq(schema.user.id, protectedHarness.seeded!.superAdminUserId));
        const anonymous = createTestSession(protectedHarness.app);
        const path = "/api/auth/forgot-password";
        expect((await anonymous.json(path, "POST", { email: user!.email })).status).toBe(400);
        expect(log).toHaveLength(0);
        const headers = { "x-captcha-response": "test-captcha" };
        expect((await anonymous.json(path, "POST", { email: user!.email }, headers)).status).toBe(
          200,
        );
        expect(log).toEqual([
          expect.objectContaining({ event: "mail.degraded", text: REDACTED_VALUE }),
        ]);
        expect((await anonymous.json(path, "POST", { email: user!.email }, headers)).status).toBe(
          429,
        );
      } finally {
        await protectedHarness.dispose();
      }
    } finally {
      turnstile.close();
    }
  });
});
