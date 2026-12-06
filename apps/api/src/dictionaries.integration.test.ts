import { DICT_CODES, DICT_TAG_VARIANTS, ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dictTypeCacheKey } from "./modules/dictionaries/service";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "./test-utils/harness";

describe("Spec 04-02 — Dictionary & Dictionary Item CRUD, Redis cache invalidation & guards (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let rootDeptId: number;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
    rootDeptId = harness.seeded!.rootDepartment.id;
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("reads seeded Dictionaries through Redis cache, invalidates immediately on writes, blocks non-empty deletion, and enforces uniqueness", async () => {
    // 1. Seeded dictionary lookup populates Redis dict:type:sys_common_status
    const seededRes = await admin.request(`/api/dictionaries/by-code/${DICT_CODES.COMMON_STATUS}`);
    expect(seededRes.status).toBe(200);
    const seededPayload = (await seededRes.json()) as {
      code: string;
      items: Array<{ value: string; label: string; tagVariant: string }>;
    };
    expect(seededPayload.items.map((item) => item.value)).toEqual(["active", "disabled"]);
    expect(await harness.redis.get(dictTypeCacheKey(DICT_CODES.COMMON_STATUS))).toBeTruthy();

    // 2. Create a new Dictionary and reject duplicate code (409)
    const createTypeRes = await admin.json("/api/dictionaries", "POST", {
      code: "order_priority",
      name: "工单优先级",
      remark: "用于工单列表标签展示",
    });
    expect(createTypeRes.status).toBe(201);
    const createdType = (await createTypeRes.json()) as { id: number; code: string };

    const dupTypeRes = await admin.json("/api/dictionaries", "POST", {
      code: "order_priority",
      name: "重复编码",
    });
    expect(dupTypeRes.status).toBe(409);
    expect(errorResponseSchema.parse(await dupTypeRes.json()).code).toBe(ERROR_CODES.CONFLICT);

    // 3. Create Dictionary Items, enforce unique (dict_type_id, value), and verify single default toggle
    const createLow = await admin.json(`/api/dictionaries/${createdType.id}/items`, "POST", {
      label: "普通",
      value: "normal",
      tagVariant: DICT_TAG_VARIANTS.SECONDARY,
      sortOrder: 10,
      isDefault: true,
    });
    expect(createLow.status).toBe(201);
    const lowItem = (await createLow.json()) as { id: number };

    const dupItem = await admin.json(`/api/dictionaries/${createdType.id}/items`, "POST", {
      label: "重复值",
      value: "normal",
      tagVariant: DICT_TAG_VARIANTS.DEFAULT,
      sortOrder: 15,
    });
    expect(dupItem.status).toBe(409);

    const createUrgent = await admin.json(`/api/dictionaries/${createdType.id}/items`, "POST", {
      label: "紧急",
      value: "urgent",
      tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
      sortOrder: 20,
      isDefault: true,
    });
    expect(createUrgent.status).toBe(201);
    const urgentItem = (await createUrgent.json()) as { id: number };

    // Warm Redis cache and verify only latest default is marked true
    const cachedLookup1 = await admin.request("/api/dictionaries/by-code/order_priority");
    expect(cachedLookup1.status).toBe(200);
    const body1 = (await cachedLookup1.json()) as {
      items: Array<{ value: string; label: string; isDefault: boolean }>;
    };
    expect(body1.items).toEqual([
      expect.objectContaining({ value: "normal", label: "普通", isDefault: false }),
      expect.objectContaining({ value: "urgent", label: "紧急", isDefault: true }),
    ]);
    expect(await harness.redis.get(dictTypeCacheKey("order_priority"))).toBeTruthy();

    // 4. Update item label -> Redis cache key is invalidated and next lookup sees latest label immediately
    const patchItemRes = await admin.json(
      `/api/dictionaries/${createdType.id}/items/${urgentItem.id}`,
      "PATCH",
      { label: "特急" },
    );
    expect(patchItemRes.status).toBe(200);
    expect(await harness.redis.get(dictTypeCacheKey("order_priority"))).toBeNull();

    const cachedLookup2 = await admin.request("/api/dictionaries/by-code/order_priority");
    const body2 = (await cachedLookup2.json()) as {
      items: Array<{ value: string; label: string }>;
    };
    expect(body2.items.find((item) => item.value === "urgent")?.label).toBe("特急");

    // 4b. Disabling a single item hides it from public lookup while active items remain
    expect(
      (
        await admin.json(`/api/dictionaries/${createdType.id}/items/${lowItem.id}`, "PATCH", {
          status: "disabled",
        })
      ).status,
    ).toBe(200);
    const partialLookup = await admin.request("/api/dictionaries/by-code/order_priority");
    expect(
      ((await partialLookup.json()) as { items: Array<{ value: string }> }).items.map(
        (item) => item.value,
      ),
    ).toEqual(["urgent"]);

    // 4c. Unknown or syntactically invalid codes never pollute Redis
    expect((await admin.request("/api/dictionaries/by-code/nonexistent_dict_xyz")).status).toBe(
      200,
    );
    expect(await harness.redis.get(dictTypeCacheKey("nonexistent_dict_xyz"))).toBeNull();
    expect((await admin.request("/api/dictionaries/by-code/bad:code*")).status).toBe(200);
    expect(await harness.redis.get(dictTypeCacheKey("bad:code*"))).toBeNull();

    // 5. Disabling the Dictionary invalidates cache and hides items from public lookup
    expect(
      (await admin.json(`/api/dictionaries/${createdType.id}`, "PATCH", { status: "disabled" }))
        .status,
    ).toBe(200);
    const disabledLookup = await admin.request("/api/dictionaries/by-code/order_priority");
    expect(((await disabledLookup.json()) as { items: unknown[] }).items).toEqual([]);

    // 6. Deleting a Dictionary that still has items is rejected with 409 CONFLICT
    const delNonEmpty = await admin.json(`/api/dictionaries/${createdType.id}`, "DELETE");
    expect(delNonEmpty.status).toBe(409);
    expect(errorResponseSchema.parse(await delNonEmpty.json()).code).toBe(ERROR_CODES.CONFLICT);

    // 7. Manual cache refresh clears all dict:type:* keys
    const refreshRes = await admin.json("/api/dictionaries/refresh-cache", "POST");
    expect(refreshRes.status).toBe(200);
    expect(
      ((await refreshRes.json()) as { clearedKeys: number }).clearedKeys,
    ).toBeGreaterThanOrEqual(1);
    expect(await harness.redis.get(dictTypeCacheKey(DICT_CODES.COMMON_STATUS))).toBeNull();

    // 8. Delete all items, then deleting the empty Dictionary succeeds
    expect(
      (await admin.json(`/api/dictionaries/${createdType.id}/items/${lowItem.id}`, "DELETE"))
        .status,
    ).toBe(200);
    expect(
      (await admin.json(`/api/dictionaries/${createdType.id}/items/${urgentItem.id}`, "DELETE"))
        .status,
    ).toBe(200);
    expect((await admin.json(`/api/dictionaries/${createdType.id}`, "DELETE")).status).toBe(200);
  });

  it("allows any authenticated User to read /by-code/{code} while returning 403 on management endpoints without permissions", async () => {
    await harness.auth.api.createUser({
      body: {
        email: "plaindict@example.com",
        password: "Password123!",
        name: "Plain Dict User",
        data: { username: "plaindict", deptId: rootDeptId },
      },
    });
    const plainSession = await harness.signIn("plaindict", "Password123!");

    // Read-only dictionary lookup works for any authenticated User
    expect(
      (await plainSession.request(`/api/dictionaries/by-code/${DICT_CODES.USER_STATUS}`)).status,
    ).toBe(200);

    // Management endpoints reject with 403 across all list/create/update/delete/refresh operations
    expect((await plainSession.request("/api/dictionaries")).status).toBe(403);
    expect(
      (
        await plainSession.json("/api/dictionaries", "POST", {
          code: "unauth_dict",
          name: "越权字典",
        })
      ).status,
    ).toBe(403);
    expect(
      (await plainSession.json("/api/dictionaries/1", "PATCH", { name: "越权改名" })).status,
    ).toBe(403);
    expect((await plainSession.json("/api/dictionaries/1", "DELETE")).status).toBe(403);
    expect((await plainSession.request("/api/dictionaries/1/items")).status).toBe(403);
    expect(
      (
        await plainSession.json("/api/dictionaries/1/items", "POST", {
          label: "越权",
          value: "x",
        })
      ).status,
    ).toBe(403);
    expect(
      (await plainSession.json("/api/dictionaries/1/items/1", "PATCH", { label: "越权" })).status,
    ).toBe(403);
    expect((await plainSession.json("/api/dictionaries/1/items/1", "DELETE")).status).toBe(403);
    expect((await plainSession.json("/api/dictionaries/refresh-cache", "POST")).status).toBe(403);
  });
});
