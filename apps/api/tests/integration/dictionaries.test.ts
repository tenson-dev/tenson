import { schema, seedRbacCore } from "@workspace/db";
import { DICT_CODES, DICT_TAG_VARIANTS, ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  listDictItemsResponseSchema,
  listDictTypesResponseSchema,
} from "../../src/modules/dictionaries/schema";
import { dictTypeCacheKey } from "../../src/modules/dictionaries/service";
import { spyOnCacheInvalidation } from "../support/cache-invalidation";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../support/harness";
import { pauseDatabaseRead } from "../support/pause-database-read";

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

  it("does not overwrite a new Dictionary with a lookup started before the update", async () => {
    const code = "concurrent_lookup";
    const type = await admin.json("/api/dictionaries", "POST", { code, name: "Concurrent" });
    const { id } = (await type.json()) as { id: number };
    const items = `/api/dictionaries/${id}/items`;
    const item = await admin.json(items, "POST", { label: "Before", value: "one" });
    const { id: itemId } = (await item.json()) as { id: number };
    const path = `/api/dictionaries/by-code/${code}`;
    const paused = pauseDatabaseRead(harness.pool, "Before");
    const inFlight = admin.request(path);
    try {
      await paused.waitForRead(inFlight);
      expect((await admin.json(`${items}/${itemId}`, "PATCH", { label: "After" })).status).toBe(
        200,
      );
      expect(await (await admin.request(path)).json()).toMatchObject({
        items: [{ label: "After" }],
      });
    } finally {
      paused.release();
    }
    expect(await (await inFlight).json()).toMatchObject({ items: [{ label: "Before" }] });
    expect(await (await admin.request(path)).json()).toMatchObject({ items: [{ label: "After" }] });
  });

  it("reads seeded Dictionaries through Redis cache, invalidates immediately on writes, blocks non-empty deletion, and enforces uniqueness", async () => {
    // 1. Seeded dictionary lookup populates Redis {dict}:type:sys_common_status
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
    expect(await patchItemRes.json()).toMatchObject({
      label: "特急",
      value: "urgent",
      isDefault: true,
      tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
      sortOrder: 20,
    });
    expect(await harness.redis.get(dictTypeCacheKey("order_priority"))).toBeNull();

    const duplicateEdit = await admin.json(
      `/api/dictionaries/${createdType.id}/items/${lowItem.id}`,
      "PATCH",
      { value: " urgent ", isDefault: true },
    );
    expect(duplicateEdit.status).toBe(409);

    const cachedLookup2 = await admin.request("/api/dictionaries/by-code/order_priority");
    const body2 = (await cachedLookup2.json()) as {
      items: Array<{ value: string; label: string }>;
    };
    expect(body2.items).toMatchObject([
      { value: "normal", label: "普通", isDefault: false },
      { value: "urgent", label: "特急", isDefault: true },
    ]);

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

    // 7. Manual cache refresh clears all {dict}:type:* keys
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

  it("audits each committed Dictionary and Dictionary Item change once before Redis invalidation fails", async () => {
    const code = "audit_cache_outage";
    const { sysAuditLogs: audit, sysDictTypes: types, sysDictData: items } = schema;
    const readChanges = () =>
      harness.db
        .select({
          id: audit.id,
          action: audit.action,
          statusCode: audit.statusCode,
          payload: audit.payload,
        })
        .from(audit)
        .where(
          sql`coalesce(${audit.payload} #>> '{meta,dictCode}', ${audit.payload} #>> '{after,code}', ${audit.payload} #>> '{before,code}') = ${code}`,
        )
        .orderBy(audit.id);
    const idsAtInvalidation: Array<number | undefined> = [];
    const outage = spyOnCacheInvalidation(harness.redis).mockImplementation(
      async (_count, _generation, ...keys) => {
        expect(keys).toContain(dictTypeCacheKey(code));
        idsAtInvalidation.push((await readChanges()).at(-1)?.id);
        throw new Error("Simulated Dictionary cache outage");
      },
    );

    try {
      const path = "/api/dictionaries";
      expect((await admin.json(path, "POST", { code, name: "Before" })).status).toBe(500);
      const [type] = await harness.db.select().from(types).where(eq(types.code, code));
      expect(type?.name).toBe("Before");
      const typePath = `${path}/${type!.id}`;
      expect((await admin.json(typePath, "PATCH", { name: "After" })).status).toBe(500);

      const item = { label: "Initial", value: "one" };
      expect((await admin.json(`${typePath}/items`, "POST", item)).status).toBe(500);
      const [created] = await harness.db.select().from(items).where(eq(items.dictTypeId, type!.id));
      expect(created).toMatchObject(item);
      const itemPath = `${typePath}/items/${created!.id}`;
      expect((await admin.json(itemPath, "PATCH", { label: "Updated" })).status).toBe(500);
      expect((await admin.json(itemPath, "DELETE")).status).toBe(500);
      expect((await admin.json(typePath, "DELETE")).status).toBe(500);
      expect(await harness.db.$count(types, eq(types.code, code))).toBe(0);
    } finally {
      outage.mockRestore();
    }

    const changes = await readChanges();
    expect(changes).toMatchObject([
      { action: "system:dict:create", statusCode: 201, payload: { after: { name: "Before" } } },
      { action: "system:dict:update", statusCode: 200, payload: { after: { name: "After" } } },
      {
        action: "system:dict:item:create",
        statusCode: 201,
        payload: { after: { label: "Initial" } },
      },
      {
        action: "system:dict:item:update",
        statusCode: 200,
        payload: { after: { label: "Updated" } },
      },
      {
        action: "system:dict:item:delete",
        statusCode: 200,
        payload: { before: { label: "Updated" }, after: null },
      },
      {
        action: "system:dict:delete",
        statusCode: 200,
        payload: { before: { name: "After" }, after: null },
      },
    ]);
    expect(idsAtInvalidation).toEqual(changes.map(({ id }) => id));
  });

  it("allows any authenticated User to read /by-code/{code} while returning 403 on management endpoints without permissions", async () => {
    await harness.createUser({
      email: "plaindict@example.com",
      password: "Password123!",
      name: "Plain Dict User",
      username: "plaindict",
      deptId: rootDeptId,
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

  it("localizes the authenticated lookup from one Redis cache and records edits and deletions together with their Entity Translations", async () => {
    const code = "localized_workflow";
    const path = "/api/dictionaries/by-code/" + code;
    const createDict = await admin.json("/api/dictionaries", "POST", {
      code,
      name: "流程类型",
      translations: { "en-US": "  Workflow type ", "ja-JP": "処理タイプ" },
    });
    expect(createDict.status).toBe(201);
    const dictionary = (await createDict.json()) as { id: number };
    expect(dictionary).toMatchObject({
      name: "流程类型",
      translations: { "en-US": "Workflow type", "ja-JP": "処理タイプ" },
    });

    const dictionaryPath = "/api/dictionaries/" + dictionary.id;
    const invalid = await admin.json(dictionaryPath, "PATCH", {
      translations: { "zh-CN": "无效的翻译" },
    });
    expect(invalid.status).toBe(400);

    const itemsPath = dictionaryPath + "/items";
    const createItem = await admin.json(itemsPath, "POST", {
      label: "待审批",
      value: "awaiting",
      translations: { "en-US": "Awaiting approval", "ja-JP": "承認待ち" },
    });
    expect(createItem.status).toBe(201);
    const item = (await createItem.json()) as { id: number };
    const itemPath = itemsPath + "/" + item.id;
    const entityId = String(item.id);
    const itemTranslation = and(
      eq(schema.sysTranslations.entityType, "dict_item"),
      eq(schema.sysTranslations.entityId, entityId),
    );

    const english = await admin.request(path, { headers: { "Accept-Language": "en-US" } });
    expect(english.status).toBe(200);
    const cached = await harness.redis.get(dictTypeCacheKey(code));
    expect(cached).not.toBeNull();
    const labels = { "zh-CN": "待审批", "en-US": "Awaiting approval", "ja-JP": "承認待ち" };
    expect(await english.json()).toMatchObject({
      items: [{ value: "awaiting", label: "Awaiting approval", labels }],
    });

    const japanese = await admin.request(path, { headers: { "Accept-Language": "ja-JP" } });
    expect(await japanese.json()).toMatchObject({
      items: [{ value: "awaiting", label: "承認待ち", labels }],
    });
    expect(await harness.redis.get(dictTypeCacheKey(code))).toBe(cached);

    const cleared = await admin.json(itemPath, "PATCH", {
      translations: { "en-US": "  \t " },
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({
      label: "待审批",
      translations: { "ja-JP": "承認待ち" },
    });
    expect(await harness.redis.get(dictTypeCacheKey(code))).toBeNull();
    const rows = await harness.db.select().from(schema.sysTranslations).where(itemTranslation);
    expect(rows.map((row) => [row.locale, row.translations])).toEqual([
      ["ja-JP", { label: "承認待ち" }],
    ]);
    const englishAfterClear = await admin.request(path, {
      headers: { "Accept-Language": "en-US" },
    });
    expect(await englishAfterClear.json()).toMatchObject({
      items: [{ value: "awaiting", label: "待审批", labels: { ...labels, "en-US": "待审批" } }],
    });

    const [audit] = await harness.db
      .select({ payload: schema.sysAuditLogs.payload })
      .from(schema.sysAuditLogs)
      .where(and(eq(schema.sysAuditLogs.path, itemPath), eq(schema.sysAuditLogs.method, "PATCH")))
      .orderBy(desc(schema.sysAuditLogs.id))
      .limit(1);
    expect(audit?.payload?.before).toMatchObject({
      translations: { "en-US": "Awaiting approval", "ja-JP": "承認待ち" },
    });
    expect(audit?.payload?.after).toMatchObject({ translations: { "ja-JP": "承認待ち" } });

    const typeTranslation = and(
      eq(schema.sysTranslations.entityType, "dict_type"),
      eq(schema.sysTranslations.entityId, String(dictionary.id)),
    );
    expect((await admin.json(dictionaryPath, "DELETE")).status).toBe(409);
    expect(
      await harness.db.select().from(schema.sysTranslations).where(typeTranslation),
    ).toHaveLength(2);

    expect((await admin.json(itemPath, "DELETE")).status).toBe(200);
    expect(await harness.db.select().from(schema.sysTranslations).where(itemTranslation)).toEqual(
      [],
    );
    expect((await admin.json(dictionaryPath, "DELETE")).status).toBe(200);
    expect(await harness.db.select().from(schema.sysTranslations).where(typeTranslation)).toEqual(
      [],
    );
  });

  it("searches across Locales and sorts effective Dictionary names before pagination", async () => {
    const createTranslated = async (
      code: string,
      name: string,
      translations: Record<string, string>,
    ) => {
      const response = await admin.json("/api/dictionaries", "POST", { code, name, translations });
      expect(response.status).toBe(201);
      return (await response.json()) as { id: number; code: string };
    };

    const first = await createTranslated("locale_order_first", "A 中文", {
      "en-US": "Zebra",
      "ja-JP": "A アルファ",
    });
    const second = await createTranslated("locale_order_second", "Z 中文", {
      "en-US": "Alpha",
      "ja-JP": "Z ゼータ",
    });
    const fallback = await createTranslated("locale_order_fallback", "Midpoint", {});

    // A blank value already in storage must not sort ahead of effective translated names.
    await harness.db.insert(schema.sysTranslations).values({
      entityType: "dict_type",
      entityId: String(fallback.id),
      locale: "en-US",
      translations: { name: " " },
    });

    await expect(
      harness.db.execute(sql`
        INSERT INTO sys_translations (entity_type, entity_id, locale, translations)
        VALUES ('dict_type', ${String(fallback.id)}, 'zh-CN', '{"name":"unsupported-default-name"}')
      `),
    ).rejects.toMatchObject({
      cause: { code: "23514", constraint: "sys_translations_non_default_locale_chk" },
    });

    await harness.db.execute(sql`
      INSERT INTO sys_translations (entity_type, entity_id, locale, translations)
      VALUES ('dict_type', ${String(fallback.id)}, 'fr-FR', '{"name":"unsupported-foreign-name"}')
    `);

    const listCodes = async (locale: string, keyword: string, page = 1, pageSize = 10) => {
      const query = new URLSearchParams({
        keyword,
        sortBy: "name",
        page: String(page),
        pageSize: String(pageSize),
      });
      const response = await admin.request("/api/dictionaries?" + query.toString(), {
        headers: { "Accept-Language": locale },
      });
      expect(response.status).toBe(200);
      const data = (await response.json()) as { total: number; items: Array<{ code: string }> };
      return { total: data.total, codes: data.items.map((entry) => entry.code) };
    };

    expect(await listCodes("en-US", "locale_order", 2, 1)).toEqual({
      total: 3,
      codes: [fallback.code],
    });
    expect(await listCodes("en-US", "locale_order")).toEqual({
      total: 3,
      codes: [second.code, fallback.code, first.code],
    });
    for (const locale of ["zh-CN", "ja-JP"]) {
      expect(await listCodes(locale, "locale_order")).toEqual({
        total: 3,
        codes: [first.code, fallback.code, second.code],
      });
    }
    expect(await listCodes("ja-JP", "alpha")).toEqual({ total: 1, codes: [second.code] });
    expect(await listCodes("zh-CN", "ゼータ")).toEqual({ total: 1, codes: [second.code] });
    expect(await listCodes("en-US", "中文")).toEqual({
      total: 2,
      codes: [second.code, first.code],
    });
    expect(await listCodes("en-US", "locale%order")).toEqual({ total: 0, codes: [] });
    expect(await listCodes("en-US", "unsupported-")).toEqual({ total: 0, codes: [] });
  });

  it("seeds both Entity Translation Locales for all built-in Dictionaries and Dictionary Items and only fills gaps on rerun", async () => {
    const dictionaries = await harness.db
      .select({ id: schema.sysDictTypes.id, code: schema.sysDictTypes.code })
      .from(schema.sysDictTypes)
      .where(inArray(schema.sysDictTypes.code, Object.values(DICT_CODES)));
    expect(dictionaries).toHaveLength(5);

    const items = await harness.db
      .select({ id: schema.sysDictData.id, dictTypeId: schema.sysDictData.dictTypeId })
      .from(schema.sysDictData)
      .where(
        inArray(
          schema.sysDictData.dictTypeId,
          dictionaries.map((dict) => dict.id),
        ),
      );
    const translations = await harness.db.select().from(schema.sysTranslations);
    for (const [entityType, field, entities] of [
      ["dict_type", "name", dictionaries],
      ["dict_item", "label", items],
    ] as const) {
      for (const { id } of entities) {
        const records = translations.filter(
          (row) => row.entityType === entityType && row.entityId === String(id),
        );
        expect(records.map((row) => row.locale).sort()).toEqual(["en-US", "ja-JP"]);
        expect(
          records.every(
            (row) =>
              typeof row.translations[field] === "string" && row.translations[field].length > 0,
          ),
        ).toBe(true);
      }
    }

    const dictionary = dictionaries.find((entry) => entry.code === DICT_CODES.NOTICE_TYPE);
    const item = items.find((entry) => entry.dictTypeId === dictionary?.id);
    if (!dictionary || !item) throw new Error("Seeded Dictionary and Dictionary Item are required");
    const name = and(
      eq(schema.sysTranslations.entityType, "dict_type"),
      eq(schema.sysTranslations.entityId, String(dictionary.id)),
    );
    const label = and(
      eq(schema.sysTranslations.entityType, "dict_item"),
      eq(schema.sysTranslations.entityId, String(item.id)),
    );
    await harness.db
      .update(schema.sysTranslations)
      .set({ translations: { name: "Operator-edited name" } })
      .where(and(name, eq(schema.sysTranslations.locale, "en-US")));
    await harness.db
      .delete(schema.sysTranslations)
      .where(and(label, eq(schema.sysTranslations.locale, "ja-JP")));

    await seedRbacCore(harness.db);
    expect(await harness.db.select().from(schema.sysTranslations).where(name)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          locale: "en-US",
          translations: { name: "Operator-edited name" },
        }),
      ]),
    );
    expect(await harness.db.select().from(schema.sysTranslations).where(label)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ locale: "ja-JP", translations: { label: expect.any(String) } }),
      ]),
    );
  });

  it.each(Object.values(DICT_CODES))(
    "protects the built-in Dictionary %s and its Dictionary Items from deletion even by a Super Admin",
    async (code) => {
      const list = await admin.request(`/api/dictionaries?keyword=${code}`);
      const { items: types } = listDictTypesResponseSchema.parse(await list.json());
      const dictionary = types.find((type) => type.code === code);
      if (!dictionary) throw new Error(`Missing seeded Dictionary ${code}`);
      const path = `/api/dictionaries/${dictionary.id}`;
      const itemsPath = `${path}/items`;
      const { items } = listDictItemsResponseSchema.parse(
        await (await admin.request(itemsPath)).json(),
      );
      expect(items.length).toBeGreaterThan(0);

      for (const target of [...items.map((item) => `${itemsPath}/${item.id}`), path]) {
        const response = await admin.json(target, "DELETE");
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          messageKey: "errors.builtinDictionaryProtected",
        });
      }
      expect(await (await admin.request(itemsPath)).json()).toEqual({ items });
    },
  );

  it("restricts built-in values while retaining valid defaults and excluding unsupported stored items", async () => {
    for (const [code, value] of [
      [DICT_CODES.NOTICE_TYPE, "maintenance"],
      [DICT_CODES.USER_STATUS, "pending"],
    ] as const) {
      const [type] = await harness.db
        .select()
        .from(schema.sysDictTypes)
        .where(eq(schema.sysDictTypes.code, code));
      const path = `/api/dictionaries/${type!.id}/items`;
      const invalid = await admin.json(path, "POST", { value, label: "新增状态", isDefault: true });
      expect(invalid.status).toBe(400);
      const { items } = (await (await admin.request(path)).json()) as {
        items: { id: number; value: string }[];
      };
      const changed = await admin.json(path + "/" + items[0]!.id, "PATCH", { value });
      expect(changed.status).toBe(400);
      await harness.db
        .insert(schema.sysDictData)
        .values({ dictTypeId: type!.id, value, label: "历史值" });
      const valid = items[1]!;
      expect((await admin.json(path + "/" + valid.id, "PATCH", { isDefault: true })).status).toBe(
        200,
      );
      const lookup = await admin.request("/api/dictionaries/by-code/" + code);
      const result = (await lookup.json()) as { items: { value: string; isDefault: boolean }[] };
      expect(result.items.map((item) => item.value)).toEqual(items.map((item) => item.value));
      expect(result.items.filter((item) => item.isDefault).map((item) => item.value)).toEqual([
        valid.value,
      ]);
    }
  });
});
