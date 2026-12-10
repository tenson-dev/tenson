import { schema } from "@workspace/db";
import { DICT_CODES, ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createApiTestHarness,
  createTestSession,
  type ApiTestHarness,
  type TestSession,
} from "./test-utils/harness";

describe("API error localization", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });

    harness.app.get("/api/fixtures/duplicate-dictionary", async (c) => {
      await harness.db.insert(schema.sysDictTypes).values({
        code: DICT_CODES.COMMON_STATUS,
        name: "Fixture",
      });
      return c.body(null, 204);
    });
    harness.app.get("/api/fixtures/missing-dictionary", async (c) => {
      await harness.db.insert(schema.sysDictData).values({
        dictTypeId: -1,
        value: "fixture",
        label: "Fixture",
      });
      return c.body(null, 204);
    });
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it.each([
    ["zh-CN", "用户名或密码错误", "请输入合法的手机号", "数字"],
    ["en-US", "username or password is incorrect", "Enter a valid phone number", "received number"],
    ["ja-JP", "ユーザー名またはパスワードが正しくありません", "電話番号は 7～20 桁", "数値"],
  ])(
    "localizes credential errors and static validation in %s",
    async (locale, login, phone, structure) => {
      const headers = { "accept-language": locale };
      const anonymous = createTestSession(harness.app);
      const signIn = await anonymous.json(
        "/api/auth/sign-in",
        "POST",
        { username: "admin", password: "wrong-password" },
        headers,
      );
      expect(signIn.status).toBe(401);
      expect(signIn.headers.get("content-language")).toBe(locale);
      expect(errorResponseSchema.parse(await signIn.json())).toMatchObject({
        code: ERROR_CODES.UNAUTHORIZED,
        messageKey: "errors.invalidCredentials",
        message: expect.stringContaining(login),
      });

      const invalid = await admin.json(
        "/api/me/profile",
        "PATCH",
        { name: 1234, phone: "private-invalid-number" },
        headers,
      );
      expect(invalid.status).toBe(400);
      const body = errorResponseSchema.parse(await invalid.json());
      expect(body.code).toBe(ERROR_CODES.VALIDATION_ERROR);
      expect(body.message).toContain(phone);
      expect(body.message).toContain(structure);
      expect(JSON.stringify(body)).not.toContain("private-invalid-number");
    },
  );

  it("localizes PostgreSQL constraints without exposing database internals", async () => {
    const duplicate = await harness.app.request("/api/fixtures/duplicate-dictionary", {
      headers: { "accept-language": "en-US" },
    });
    expect(duplicate.status).toBe(409);
    expect(errorResponseSchema.parse(await duplicate.json())).toMatchObject({
      code: ERROR_CODES.CONFLICT,
      messageKey: "errors.duplicateResource",
      message: "A record with the same value already exists.",
    });

    const foreignKey = await harness.app.request("/api/fixtures/missing-dictionary", {
      headers: { "accept-language": "ja-JP" },
    });
    expect(foreignKey.status).toBe(409);
    expect(errorResponseSchema.parse(await foreignKey.json())).toMatchObject({
      code: ERROR_CODES.CONFLICT,
      messageKey: "errors.relatedResource",
      message: "関連データがあるため操作を完了できません。",
    });
  });

  it("replays static validation in the retry Locale and preserves the original Request ID", async () => {
    const idempotencyKey = "localized-static-validation";
    const body = { name: 1234, phone: "private-invalid-number" };
    const first = await admin.json("/api/me/profile", "PATCH", body, {
      "Idempotency-Key": idempotencyKey,
      "Accept-Language": "en-US",
    });
    expect(first.status).toBe(400);
    expect(first.headers.get("Content-Language")).toBe("en-US");
    const original = errorResponseSchema.parse(await first.json());
    expect(original.message).toContain("Enter a valid phone number");
    const replay = await admin.json("/api/me/profile", "PATCH", body, {
      "Idempotency-Key": idempotencyKey,
      "Accept-Language": "ja-JP",
    });
    expect(replay.status).toBe(400);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(replay.headers.get("Content-Language")).toBe("ja-JP");
    const localized = errorResponseSchema.parse(await replay.json());
    expect(localized).toMatchObject({
      code: original.code,
      messageKey: original.messageKey,
      requestId: original.requestId,
      message: expect.stringContaining("電話番号は 7～20 桁"),
      details: expect.arrayContaining([
        expect.objectContaining({ path: ["name"], message: expect.stringContaining("数値") }),
      ]),
    });
    expect(JSON.stringify(localized)).not.toContain("private-invalid-number");
  });

  it("replays a business conflict in another Locale after its underlying condition changes", async () => {
    const body = { code: "idempotent_i18n", name: "重放测试" };
    const created = await admin.json("/api/dictionaries", "POST", body);
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const idempotencyKey = "localized-dictionary-conflict";
    const first = await admin.json("/api/dictionaries", "POST", body, {
      "Idempotency-Key": idempotencyKey,
      "Accept-Language": "en-US",
    });
    expect(first.status).toBe(409);
    const original = errorResponseSchema.parse(await first.json());
    expect(original.message).toContain("already exists");
    expect((await admin.json(`/api/dictionaries/${id}`, "DELETE")).status).toBe(200);

    const replay = await admin.json("/api/dictionaries", "POST", body, {
      "Idempotency-Key": idempotencyKey,
      "Accept-Language": "ja-JP",
    });
    expect(replay.status).toBe(409);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(replay.headers.get("Content-Language")).toBe("ja-JP");
    expect(errorResponseSchema.parse(await replay.json())).toMatchObject({
      code: original.code,
      messageKey: "errors.dictionaryCodeExists",
      message: expect.stringContaining("既に存在"),
      requestId: original.requestId,
    });
  });

  it("localizes a middleware failure without changing its status or error code", async () => {
    const response = await admin.json(
      "/api/me/profile",
      "PATCH",
      { name: "Ignored" },
      { "accept-language": "ja-JP", "idempotency-key": "invalid key" },
    );
    expect(response.status).toBe(400);
    expect(errorResponseSchema.parse(await response.json())).toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
      messageKey: "errors.idempotencyKeyInvalid",
      message: expect.stringContaining("表示可能な ASCII 文字"),
    });
  });
});
