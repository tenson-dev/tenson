import { argon2Sync } from "node:crypto";

import { schema } from "@tenson/db";
import {
  passwordExpiryDaysSetting,
  passwordHistorySetting,
  passwordRequireSymbolSetting,
} from "@tenson/shared/settings";
import { solveChallenge, type Challenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/sha";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { REDIS_KEY_PREFIXES } from "../../../src/lib/redis-namespaces";
import { prepareUserInserts } from "../../../src/modules/sessions/credentials";
import {
  createApiTestHarness,
  createTestSession,
  type ApiTestHarness,
  waitForCondition,
} from "../../support/harness";

describe("Credential resilience", () => {
  let h: ApiTestHarness;

  beforeAll(async () => {
    h = await createApiTestHarness({ seed: true });
  });
  afterAll(async () => {
    await h?.dispose();
  });

  it("locks a login name independently of IP and lets an authorized User clear the lock", async () => {
    const admin = await h.signIn("admin", "Admin123!");
    const user = await h.createUser({
      username: "temporarylock",
      email: "temporarylock@example.com",
      name: "Test User",
      password: "Original123!",
    });
    const anonymous = createTestSession(h.app);
    const signIn = (password: string, seq: number, username = "temporarylock") =>
      anonymous.json(
        "/api/auth/sign-in",
        "POST",
        { username, password },
        {
          "x-forwarded-for": `203.0.113.${seq}, 127.0.0.1`,
        },
      );
    for (let i = 1; i <= 5; i++) expect((await signIn("Wrong123!", i)).status).toBe(401);
    const locked = await signIn("Original123!", 6, "TEMPORARYLOCK");
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    const logs = await h.db
      .select()
      .from(schema.sysLoginLogs)
      .where(eq(schema.sysLoginLogs.userId, user.id));
    expect(logs).toContainEqual(
      expect.objectContaining({ status: "failure", failReason: "LOGIN_LOCKED" }),
    );
    expect((await admin.json(`/api/users/${user.id}/unlock-login`, "POST")).status).toBe(200);
    expect((await signIn("Original123!", 7)).status).toBe(200);
  });

  it("fails closed on a password reset limiter error", async () => {
    await h.redis.set(
      `${REDIS_KEY_PREFIXES.rateLimit}passwordReset:ip:203.0.113.87`,
      "not-an-integer",
      "EX",
      10,
    );
    const result = await createTestSession(h.app).json(
      "/api/auth/reset-password",
      "POST",
      { token: "unredeemed", newPassword: "Password123!" },
      { "x-forwarded-for": "203.0.113.87, 127.0.0.1" },
    );
    expect(result.status).toBe(503);
  });

  it("authenticates during bulk derivation and transparently upgrades a legacy PHC", async () => {
    const password = "Upgrade123!";
    const { id } = await h.createUser({
      username: "oldhash",
      email: "oldhash@example.com",
      name: "Old hash",
      password,
    });
    const nonce = Buffer.from("0123456789abcdef");
    const tag = argon2Sync("argon2id", {
      nonce,
      message: password,
      parallelism: 1,
      memory: 8192,
      passes: 1,
      tagLength: 32,
    });
    const oldHash = `$argon2id$v=19$m=8192,t=1,p=1$${nonce.toString("base64").replace(/=+$/, "")}$${tag.toString("base64").replace(/=+$/, "")}`;
    await h.db
      .update(schema.sysUsers)
      .set({ passwordHash: oldHash })
      .where(eq(schema.sysUsers.id, id));

    let bulkFinished = false;
    const bulk = prepareUserInserts(
      Array.from({ length: 100 }, (_, n) => ({
        id: `bulk-${n}`,
        name: "Imported User",
        username: `bulk-${n}`,
        email: `bulk-${n}@example.com`,
        password,
      })),
      true,
    ).then(() => {
      bulkFinished = true;
    });
    try {
      await h.signIn("oldhash", password);
      expect(bulkFinished).toBe(false);
      await waitForCondition(async () => {
        const [user] = await h.db.select().from(schema.sysUsers).where(eq(schema.sysUsers.id, id));
        return user?.passwordHash?.startsWith("$argon2id$v=19$m=19456,t=2,p=1$") ?? false;
      });
    } finally {
      await bulk;
    }
  });

  it("restricts forced and expired Sessions and rejects recently used passwords", async () => {
    const admin = await h.signIn("admin", "Admin123!");
    const settings = (body: Record<string, number | boolean>) =>
      admin.json("/api/settings/security", "PATCH", body);
    expect(
      (
        await settings({
          [passwordHistorySetting.key]: 2,
          [passwordRequireSymbolSetting.key]: true,
        })
      ).status,
    ).toBe(200);
    const input = {
      username: "requiredchange",
      name: "Required change",
      email: "requiredchange@example.com",
      deptId: h.seeded!.rootDepartment.id,
      password: "Initial123!",
      mustChangePassword: true,
    };
    try {
      expect(
        (await admin.json("/api/users", "POST", { ...input, password: "Aa1".repeat(4) })).status,
      ).toBe(400);
      const created = await admin.json("/api/users", "POST", input);
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };
      const userSession = await h.signIn(input.username, input.password);
      const blocked = await userSession.request("/api/me");
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toMatchObject({ messageKey: "errors.passwordChangeRequired" });
      expect((await userSession.request("/api/events/stream")).status).toBe(403);
      const change = (currentPassword: string, newPassword: string) =>
        userSession.json("/api/me/password", "POST", { currentPassword, newPassword });
      expect((await change(input.password, "Changed123!")).status).toBe(200);
      expect((await userSession.request("/api/me")).status).toBe(200);
      const reused = await change("Changed123!", input.password);
      expect(reused.status).toBe(400);
      expect(await reused.json()).toMatchObject({ messageKey: "errors.passwordReused" });

      await h.db
        .update(schema.sysUsers)
        .set({ passwordChangedAt: new Date(Date.now() - 172_800_000) })
        .where(eq(schema.sysUsers.id, id));
      expect((await settings({ [passwordExpiryDaysSetting.key]: 1 })).status).toBe(200);
      expect((await userSession.request("/api/me")).status).toBe(403);
      expect((await userSession.json("/api/auth/sign-out", "POST")).status).toBe(200);
      const reset = await admin.json(`/api/users/${id}/reset-password`, "POST", {
        newPassword: "Temporary456!",
        mustChangePassword: true,
      });
      expect(reset.status).toBe(200);
      const temporary = await h.signIn(input.username, "Temporary456!");
      expect((await temporary.request("/api/me")).status).toBe(403);
    } finally {
      await settings({
        [passwordHistorySetting.key]: 0,
        [passwordRequireSymbolSetting.key]: false,
        [passwordExpiryDaysSetting.key]: 0,
      });
    }
  });
});

describe("Self-hosted ALTCHA", () => {
  it("accepts signed work on both credential routes exactly once and rejects a changed proof", async () => {
    const h = await createApiTestHarness({
      seed: true,
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail() {
          throw new Error("An unknown email must not trigger delivery");
        },
      },
      captcha: { provider: "altcha", hmacKey: "a".repeat(32) },
      captchaPublicConfig: { provider: "altcha", siteKey: null },
    });
    try {
      const anonymous = createTestSession(h.app);
      const proof = async () => {
        const res = await anonymous.request("/api/auth/altcha/challenge");
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
        const challenge = (await res.json()) as Challenge;
        const solution = await solveChallenge({ challenge, deriveKey });
        expect(solution).not.toBeNull();
        return { challenge, solution: solution! };
      };
      const use = (path: string, value: object, payload?: object) =>
        anonymous.json(
          path,
          "POST",
          value,
          payload && {
            "x-captcha-response": Buffer.from(JSON.stringify(payload)).toString("base64"),
          },
        );
      const login = { username: "admin", password: "Admin123!" };
      const email = { email: "unknown@example.com" };
      expect((await use("/api/auth/sign-in", login)).status).toBe(400);
      const signed = await proof();
      expect(
        (
          await use("/api/auth/sign-in", login, {
            ...signed,
            challenge: { ...signed.challenge, signature: "0".repeat(64) },
          })
        ).status,
      ).toBe(400);
      const results = await Promise.all([
        use("/api/auth/sign-in", login, signed),
        use("/api/auth/sign-in", login, signed),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 400]);
      expect((await use("/api/auth/forgot-password", email, signed)).status).toBe(400);
      expect((await use("/api/auth/forgot-password", email, await proof())).status).toBe(200);
    } finally {
      await h.dispose();
    }
  });
});
