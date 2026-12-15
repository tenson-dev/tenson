import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { promisify } from "node:util";

import { createFieldCryptoKeyRing, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { asc, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  TEST_SECRET,
  type TestSession,
} from "../../support/harness";
import { exportFilteredUsers, parseXlsxResponse } from "../../support/user-export";

const AES_V1 = "11".repeat(32);
const AES_V2 = "22".repeat(32);
const INDEX_V1 = "33".repeat(32);
const INDEX_V2 = "44".repeat(32);
const PHONE = "+8613812348888";
const COLLISION = "+8613812350943";
const LEGACY_PAYLOAD = "v1:AAAAAAAAAAAAAAAA:Z5mmOZrHVo_bkZe9hVtVZA:7_IoVtKXrKsyLoU948o";

const promoted = {
  primaryKeyHex: AES_V2,
  primaryVersion: "v2",
  legacyKeys: { v1: AES_V1 },
  blindIndexKeyHex: INDEX_V2,
  blindIndexVersion: "v2",
  blindIndexBits: 8,
  secondaryBlindIndex: { version: "v1", bits: 16, keyHex: INDEX_V1 },
};

describe("Online User phone key rotation", () => {
  let harness: ApiTestHarness;
  const replicas: ReturnType<typeof createAppWithRuntime>[] = [];

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      fieldCryptoKeyRing: createFieldCryptoKeyRing({
        primaryKeyHex: AES_V1,
        legacyKeys: { v2: AES_V2 },
        blindIndexKeyHex: INDEX_V1,
        secondaryBlindIndex: { version: "v2", bits: 8, keyHex: INDEX_V2 },
      }),
    });
  }, 120_000);

  afterAll(async () => {
    await Promise.all(replicas.map((replica) => replica.close()));
    await harness?.dispose();
  });

  function replicaSession(keyRing: FieldCryptoKeyRing, admin: TestSession) {
    const replica = createAppWithRuntime({
      pool: harness.pool,
      db: harness.db,
      redis: harness.redis,
      authSecret: TEST_SECRET,
      appUrl: TEST_BASE_URL,
      trustedOrigins: [TEST_BASE_URL],
      objectStorage: harness.objectStorage,
      fieldCryptoKeyRing: keyRing,
    });
    replicas.push(replica);
    return createTestSession(replica.app, [admin.cookie]);
  }

  async function list(session: TestSession, filter: "phone" | "keyword", page = 1) {
    const params = new URLSearchParams({
      [filter]: "+86 (138) 1234.8888",
      sortBy: "username",
      sortOrder: "asc",
      pageSize: "1",
      page: String(page),
    });
    const result = await session.request(`/api/users?${params.toString()}`);
    expect(result.status).toBe(200);
    return (await result.json()) as { total: number; items: { id: string; phoneMasked: string }[] };
  }

  async function createUser(
    session: TestSession,
    username: string,
    phone: string,
    name = username,
  ) {
    const result = await session.json("/api/users", "POST", {
      username,
      name,
      email: `${username}@example.test`,
      phone,
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(result.status).toBe(201);
    return ((await result.json()) as { id: string }).id;
  }

  function storedPhones() {
    const { id, phoneEncrypted, phoneHash, updatedAt } = schema.sysUsers;
    return harness.db
      .select({ id, phoneEncrypted, phoneHash, updatedAt })
      .from(schema.sysUsers)
      .where(isNotNull(phoneEncrypted))
      .orderBy(asc(id));
  }

  async function runCli(...args: string[]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "src/scripts/reencrypt-fields.ts", ...args],
      {
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_URL: harness.databaseUrl,
          FIELD_ENCRYPTION_KEY: AES_V2,
          FIELD_ENCRYPTION_KEY_VERSION: "v2",
          FIELD_ENCRYPTION_LEGACY_KEYS: `v1:${AES_V1}`,
          BLIND_INDEX_KEY: INDEX_V2,
          BLIND_INDEX_KEY_VERSION: "v2",
          BLIND_INDEX_BITS: "8",
          BLIND_INDEX_SECONDARY_KEY: `v1:16:${INDEX_V1}`,
          FIELD_CRYPTO_ALLOW_LEGACY_FORMATS: "true",
        },
      },
    );
    return stdout
      .trim()
      .split("\n")
      .map(
        (line: string) =>
          JSON.parse(line) as {
            afterId: string;
            scanned: number;
            changed: number;
            unchanged: number;
            complete: boolean;
            dryRun: boolean;
          },
      );
  }

  it("keeps both replicas searchable while filtering collisions and resuming a real CLI run", async () => {
    const old = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const next = replicaSession(createFieldCryptoKeyRing(promoted), old);
    const archived = await createUser(old, "archived_user_phone", PHONE);
    expect(
      (
        await old.request(`/api/users/${archived}`, {
          method: "DELETE",
          headers: { origin: TEST_BASE_URL },
        })
      ).status,
    ).toBe(200);
    const first = await createUser(old, "a_legacy_user_phone", PHONE);
    const duplicate = await createUser(next, "c_current_user_phone", PHONE);
    for (const session of [old, next]) {
      expect((await list(session, "phone")).items[0]?.id).toBe(first);
      expect((await list(session, "phone", 2)).items[0]?.id).toBe(duplicate);
    }
    const legacyHash = createHmac("sha256", Buffer.from(INDEX_V1, "hex"))
      .update(`user.phone:${PHONE}`)
      .digest("hex");
    await harness.db
      .update(schema.sysUsers)
      .set({ phoneEncrypted: LEGACY_PAYLOAD, phoneHash: legacyHash })
      .where(eq(schema.sysUsers.id, first));
    const colliding = await createUser(next, "b_colliding_user_phone", COLLISION);
    const textMatch = await createUser(
      next,
      "z_keyword_text_match",
      COLLISION,
      "Notes +86 (138) 1234.8888",
    );
    const stateBefore = await storedPhones();

    expect(stateBefore.find(({ id }) => id === colliding)?.phoneHash).toBe("v2:8:b7");
    expect(stateBefore.find(({ id }) => id === duplicate)?.phoneHash).toBe("v2:8:b7");

    for (const session of [old, next]) {
      const legacy = await session.request(`/api/users/${first}/phone`);
      expect(legacy.status).toBe(200);
      expect(await legacy.json()).toMatchObject({ phone: PHONE, phoneMasked: "+86138****8888" });
      expect(await list(session, "phone")).toEqual({
        page: 1,
        pageSize: 1,
        total: 2,
        items: [expect.objectContaining({ id: first, phoneMasked: "+86138****8888" })],
      });
      expect(await list(session, "phone", 2)).toEqual({
        page: 2,
        pageSize: 1,
        total: 2,
        items: [expect.objectContaining({ id: duplicate, phoneMasked: "+86138****8888" })],
      });
      expect(await list(session, "keyword", 3)).toEqual({
        page: 3,
        pageSize: 1,
        total: 3,
        items: [expect.objectContaining({ id: textMatch })],
      });
    }

    const filteredExport = await exportFilteredUsers(next, { phone: "+86 138-1234-8888" });
    expect(filteredExport.status).toBe(200);
    const { rows } = await parseXlsxResponse(filteredExport);
    expect(rows).toHaveLength(2);
    expect(rows.flat()).toEqual(
      expect.arrayContaining(["a_legacy_user_phone", "c_current_user_phone"]),
    );
    expect(rows.flat()).not.toContain(PHONE);

    const dry = await runCli("--dry-run", "--batch-size", "2");
    expect(dry.at(-1)).toMatchObject({
      scanned: 5,
      changed: 2,
      unchanged: 3,
      complete: true,
      dryRun: true,
    });
    expect(await storedPhones()).toEqual(stateBefore);

    const [checkpoint] = await runCli("--batch-size", "1", "--max-batches", "1");
    expect(checkpoint).toMatchObject({ scanned: 1, complete: false, dryRun: false });
    const midRotation = await list(old, "phone", 2);
    expect(midRotation.total).toBe(2);
    expect(midRotation.items[0]?.id).toBe(duplicate);

    const resumed = await runCli("--batch-size", "2", "--after-id", checkpoint!.afterId);
    expect(resumed.at(-1)).toMatchObject({
      scanned: 4,
      changed: 2 - checkpoint!.changed,
      complete: true,
    });
    const stateAfter = await storedPhones();
    expect(stateAfter).toHaveLength(5);
    expect(
      stateAfter.every(
        ({ phoneEncrypted, phoneHash }) =>
          phoneEncrypted?.startsWith("v2:aad1:") && phoneHash?.startsWith("v2:8:"),
      ),
    ).toBe(true);

    const { legacyKeys: _legacy, secondaryBlindIndex: _secondary, ...active } = promoted;
    const retired = replicaSession(
      createFieldCryptoKeyRing({ ...active, allowLegacyFormats: false }),
      old,
    );
    const reveal = await retired.request(`/api/users/${first}/phone`);
    expect(reveal.status).toBe(200);
    expect(await reveal.json()).toMatchObject({ phone: PHONE });
    expect((await list(retired, "phone")).total).toBe(2);
    expect((await list(retired, "keyword")).total).toBe(3);

    const repeated = await runCli();
    expect(repeated.at(-1)).toMatchObject({ scanned: 5, changed: 0, unchanged: 5, complete: true });
    expect(await storedPhones()).toEqual(stateAfter);
  }, 90_000);
});
