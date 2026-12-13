import { type Database, schema, matchesKeyword } from "@workspace/db";
import { getBuiltinDictValues } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { and, asc, count, desc, eq, inArray, ne, or } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { createRedisJsonCache } from "../../lib/redis";
import { REDIS_CACHE_NAMESPACES } from "../../lib/redis-namespaces";
import {
  type AuditDiffCapture,
  recordAuditDiff,
  recordCommittedAuditDiff,
} from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import {
  applyTranslations,
  deleteByEntity,
  effectiveEntityTranslation,
  getTranslationLabels,
  listEntityTranslations,
  matchesEntityTranslation,
  upsertEntityTranslations,
} from "../translations/service";
import {
  type createDictItemBodySchema,
  type createDictTypeBodySchema,
  type DictDataItemDto,
  type DictPublicItemDto,
  dictPublicItemSchema,
  type DictTranslations,
  type DictTypeItemDto,
  type listDictTypesQuerySchema,
  type updateDictItemBodySchema,
  type updateDictTypeBodySchema,
} from "./schema";

// Lock the Dictionary before its items so changing the default and checking for an
// empty Dictionary on deletion see the same ordering as concurrent item writes.
async function lockDictionary(tx: DatabaseTransaction, id: number) {
  const [dictionary] = await tx
    .select()
    .from(schema.sysDictTypes)
    .where(eq(schema.sysDictTypes.id, id))
    .for("update")
    .limit(1);
  if (!dictionary) throw DomainError.notFound("errors.dictionaryNotFound");
  return dictionary;
}

async function lockDictionaryForDeletion(tx: DatabaseTransaction, id: number) {
  const dictionary = await lockDictionary(tx, id);
  // Business modules depend on the parent code and its items, even when the Dictionary is disabled.
  if (getBuiltinDictValues(dictionary.code)) {
    throw DomainError.conflict("errors.builtinDictionaryProtected");
  }
  return dictionary;
}

async function assertDictionaryValue(
  tx: DatabaseTransaction,
  dictionary: schema.DictTypeRow,
  value: string,
  current?: schema.DictItemRow,
) {
  const allowed = getBuiltinDictValues(dictionary.code);
  if (allowed && !allowed.includes(value)) {
    throw DomainError.badRequest("errors.dictionaryValueUnsupported", {
      values: allowed.join(", "),
    });
  }

  if (value === current?.value) return;
  const { sysDictData: items } = schema;
  const [duplicate] = await tx
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.dictTypeId, dictionary.id), eq(items.value, value)))
    .limit(1);
  if (duplicate && duplicate.id !== current?.id) {
    throw DomainError.conflict("errors.dictionaryValueExists", { value });
  }
}

async function clearOtherDefaults(
  tx: DatabaseTransaction,
  dictTypeId: number,
  exceptItemId?: number,
) {
  const { sysDictData: items } = schema;
  await tx
    .update(items)
    .set({ isDefault: false, updatedAt: new Date() })
    .where(
      and(
        eq(items.dictTypeId, dictTypeId),
        eq(items.isDefault, true),
        exceptItemId === undefined ? undefined : ne(items.id, exceptItemId),
      ),
    );
}

function toDictTypeAuditSnapshot(row: schema.DictTypeRow, translations: DictTranslations) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    translations,
    status: row.status,
    remark: row.remark,
  };
}

function toDictItemAuditSnapshot(row: schema.DictItemRow, translations: DictTranslations) {
  return {
    id: row.id,
    dictTypeId: row.dictTypeId,
    label: row.label,
    translations,
    value: row.value,
    tagVariant: row.tagVariant,
    sortOrder: row.sortOrder,
    isDefault: row.isDefault,
    status: row.status,
    remark: row.remark,
  };
}

export const DICT_CACHE_PREFIX = REDIS_CACHE_NAMESPACES.dict.prefix;
const DICT_CACHE_TTL_SECONDS = 3600;
const DICT_DISABLED_CACHE_TTL_SECONDS = 300;
const DICT_CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
type CachedDictItem = Omit<DictPublicItemDto, "label">;
const cachedDictItemsSchema = z.array(dictPublicItemSchema.omit({ label: true }));

export function dictTypeCacheKey(code: string): string {
  return `${DICT_CACHE_PREFIX}${code.trim().toLowerCase()}`;
}

function toDictTypeDto(
  row: schema.DictTypeRow,
  translations: DictTranslations,
  itemCount: number,
): DictTypeItemDto {
  return {
    ...toDictTypeAuditSnapshot(row, translations),
    itemCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDictItemDto(row: schema.DictItemRow, translations: DictTranslations): DictDataItemDto {
  return {
    ...toDictItemAuditSnapshot(row, translations),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isValidCachedDictItems(value: unknown): value is CachedDictItem[] {
  return cachedDictItemsSchema.safeParse(value).success;
}

export type ListDictTypesInput = z.infer<typeof listDictTypesQuerySchema>;
export type CreateDictTypeInput = z.infer<typeof createDictTypeBodySchema>;
export type UpdateDictTypeInput = z.infer<typeof updateDictTypeBodySchema>;
export type CreateDictItemInput = z.infer<typeof createDictItemBodySchema>;
export type UpdateDictItemInput = z.infer<typeof updateDictItemBodySchema>;

export function createDictionaryService(db: Database, redis: Redis) {
  const dictCache = createRedisJsonCache<CachedDictItem[]>({
    redis,
    ...REDIS_CACHE_NAMESPACES.dict,
    defaultTtlSeconds: DICT_CACHE_TTL_SECONDS,
    normalizeId: (code) => code.trim().toLowerCase(),
    isValid: isValidCachedDictItems,
    label: "dictionaries",
  });

  async function auditAndInvalidate(code: string, diff: AuditDiffCapture, statusCode?: number) {
    // 事务已提交。即使 Redis 失效失败，审计也应反映这次写入的真实结果。
    await recordCommittedAuditDiff(diff, statusCode);
    await dictCache.invalidate(code);
  }

  async function hydrateDictTypes(rows: schema.DictTypeRow[]): Promise<DictTypeItemDto[]> {
    if (rows.length === 0) return [];
    const typeIds = rows.map((row) => row.id);
    const [counts, translations] = await Promise.all([
      db
        .select({
          dictTypeId: schema.sysDictData.dictTypeId,
          itemCount: count(schema.sysDictData.id),
        })
        .from(schema.sysDictData)
        .where(inArray(schema.sysDictData.dictTypeId, typeIds))
        .groupBy(schema.sysDictData.dictTypeId),
      listEntityTranslations(db, "dict_type", typeIds),
    ]);

    const countByType = new Map(counts.map((row) => [row.dictTypeId, row.itemCount]));
    return rows.map((row) =>
      toDictTypeDto(
        row,
        getTranslationLabels(translations.get(String(row.id)), "name"),
        countByType.get(row.id) ?? 0,
      ),
    );
  }

  return {
    async getActiveItemsByCode(
      rawCode: string,
      locale: Locale,
    ): Promise<{ code: string; items: DictPublicItemDto[] }> {
      const code = rawCode.trim().toLowerCase();
      if (!DICT_CODE_PATTERN.test(code)) {
        return { code, items: [] };
      }

      const items = await dictCache.getOrLoad(code, async (normalizedCode) => {
        const [dictType] = await db
          .select({ id: schema.sysDictTypes.id, status: schema.sysDictTypes.status })
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.code, normalizedCode))
          .limit(1);

        if (!dictType) {
          // Never negative-cache arbitrary nonexistent codes from unprivileged callers (prevents Redis pollution).
          return { value: [], cache: false };
        }

        if (dictType.status !== "active") {
          return { value: [], ttlSeconds: DICT_DISABLED_CACHE_TTL_SECONDS };
        }

        const rows = await db
          .select({
            id: schema.sysDictData.id,
            label: schema.sysDictData.label,
            value: schema.sysDictData.value,
            tagVariant: schema.sysDictData.tagVariant,
            sortOrder: schema.sysDictData.sortOrder,
            isDefault: schema.sysDictData.isDefault,
          })
          .from(schema.sysDictData)
          .where(
            and(
              eq(schema.sysDictData.dictTypeId, dictType.id),
              eq(schema.sysDictData.status, "active"),
            ),
          )
          .orderBy(asc(schema.sysDictData.sortOrder), asc(schema.sysDictData.id));

        const translations = await listEntityTranslations(
          db,
          "dict_item",
          rows.map((row) => row.id),
        );
        return {
          value: rows.map(({ id, label, ...item }) => ({
            ...item,
            labels: applyTranslations(label, translations.get(String(id)), "label"),
          })),
        };
      });

      // The cache is shared by all Locales and stores the full labels map.
      // Older entries can still exist in storage or Redis. Only expose values the business accepts.
      const allowed = getBuiltinDictValues(code);
      const selectable = allowed ? items.filter((item) => allowed.includes(item.value)) : items;
      return { code, items: selectable.map((item) => ({ ...item, label: item.labels[locale] })) };
    },

    async listTypes(input: ListDictTypesInput, locale: Locale) {
      const { sysDictTypes } = schema;
      const whereClause = and(
        or(
          matchesKeyword(input.keyword, sysDictTypes.name, sysDictTypes.code),
          input.keyword?.trim()
            ? matchesEntityTranslation(db, "dict_type", sysDictTypes.id, "name", input.keyword)
            : undefined,
        ),
        input.status ? eq(sysDictTypes.status, input.status) : undefined,
      );
      const sortColumn =
        input.sortBy === "name"
          ? effectiveEntityTranslation(
              db,
              "dict_type",
              sysDictTypes.id,
              "name",
              locale,
              sysDictTypes.name,
            )
          : sysDictTypes[input.sortBy];
      const orderExpr = input.sortOrder === "desc" ? desc(sortColumn) : asc(sortColumn);

      const [total, rows] = await Promise.all([
        db.$count(schema.sysDictTypes, whereClause),
        db
          .select()
          .from(schema.sysDictTypes)
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.sysDictTypes.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: await hydrateDictTypes(rows),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async createType(input: CreateDictTypeInput): Promise<DictTypeItemDto> {
      const normalizedCode = input.code.trim().toLowerCase();
      const [existing] = await db
        .select({ id: schema.sysDictTypes.id })
        .from(schema.sysDictTypes)
        .where(eq(schema.sysDictTypes.code, normalizedCode))
        .limit(1);

      if (existing) {
        throw DomainError.conflict("errors.dictionaryCodeExists", { code: normalizedCode });
      }

      const { created, translations } = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(schema.sysDictTypes)
          .values({
            code: normalizedCode,
            name: input.name.trim(),
            status: input.status,
            remark: input.remark?.trim() || null,
          })
          .returning();

        if (!created) {
          throw new Error("Failed to insert dictionary type");
        }

        const { after } = await upsertEntityTranslations(
          tx,
          "dict_type",
          created.id,
          input.translations,
          "name",
        );
        return { created, translations: after };
      });

      await auditAndInvalidate(
        created.code,
        { before: null, after: toDictTypeAuditSnapshot(created, translations) },
        201,
      );
      return toDictTypeDto(created, translations, 0);
    },

    async updateType(id: number, input: UpdateDictTypeInput): Promise<DictTypeItemDto> {
      const { before, saved, translations, itemCount } = await db.transaction(async (tx) => {
        const locked = await lockDictionary(tx, id);

        const [saved] = await tx
          .update(schema.sysDictTypes)
          .set({
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.remark !== undefined ? { remark: input.remark?.trim() || null } : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.sysDictTypes.id, locked.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("errors.dictionaryNotFound");
        }
        const translations = await upsertEntityTranslations(
          tx,
          "dict_type",
          locked.id,
          input.translations,
          "name",
        );
        const itemCount = await tx.$count(
          schema.sysDictData,
          eq(schema.sysDictData.dictTypeId, saved.id),
        );
        return {
          before: toDictTypeAuditSnapshot(locked, translations.before),
          saved,
          translations: translations.after,
          itemCount,
        };
      });

      await auditAndInvalidate(saved.code, {
        before,
        after: toDictTypeAuditSnapshot(saved, translations),
      });
      return toDictTypeDto(saved, translations, itemCount);
    },

    async removeType(id: number): Promise<{ deleted: true; id: number }> {
      const { code, before } = await db.transaction(async (tx) => {
        const locked = await lockDictionaryForDeletion(tx, id);

        const [child] = await tx
          .select({ id: schema.sysDictData.id })
          .from(schema.sysDictData)
          .where(eq(schema.sysDictData.dictTypeId, locked.id))
          .limit(1);

        if (child) {
          throw DomainError.conflict("errors.dictionaryNotEmpty");
        }

        const translations = await listEntityTranslations(tx, "dict_type", [locked.id]);
        const before = toDictTypeAuditSnapshot(
          locked,
          getTranslationLabels(translations.get(String(locked.id)), "name"),
        );
        await deleteByEntity(tx, "dict_type", locked.id);
        await tx.delete(schema.sysDictTypes).where(eq(schema.sysDictTypes.id, locked.id));
        return { code: locked.code, before };
      });

      await auditAndInvalidate(code, { before, after: null });
      return { deleted: true, id };
    },

    async refreshCache(): Promise<{ clearedKeys: number }> {
      const clearedKeys = await dictCache.flushPrefix();
      recordAuditDiff({ meta: { clearedKeys } });
      return { clearedKeys };
    },

    async listItems(dictTypeId: number): Promise<DictDataItemDto[]> {
      const [dictType] = await db
        .select({ id: schema.sysDictTypes.id })
        .from(schema.sysDictTypes)
        .where(eq(schema.sysDictTypes.id, dictTypeId))
        .limit(1);

      if (!dictType) {
        throw DomainError.notFound("errors.dictionaryNotFound");
      }

      const rows = await db
        .select()
        .from(schema.sysDictData)
        .where(eq(schema.sysDictData.dictTypeId, dictTypeId))
        .orderBy(asc(schema.sysDictData.sortOrder), asc(schema.sysDictData.id));

      const translations = await listEntityTranslations(
        db,
        "dict_item",
        rows.map((row) => row.id),
      );
      return rows.map((row) =>
        toDictItemDto(row, getTranslationLabels(translations.get(String(row.id)), "label")),
      );
    },

    async createItem(dictTypeId: number, input: CreateDictItemInput): Promise<DictDataItemDto> {
      const result = await db.transaction(async (tx) => {
        const parent = await lockDictionary(tx, dictTypeId);

        const normalizedValue = input.value.trim();
        await assertDictionaryValue(tx, parent, normalizedValue);
        if (input.isDefault) await clearOtherDefaults(tx, parent.id);

        const [inserted] = await tx
          .insert(schema.sysDictData)
          .values({
            dictTypeId: parent.id,
            label: input.label.trim(),
            value: normalizedValue,
            tagVariant: input.tagVariant,
            sortOrder: input.sortOrder,
            isDefault: input.isDefault,
            status: input.status,
            remark: input.remark?.trim() || null,
          })
          .returning();

        if (!inserted) {
          throw new Error("Failed to insert dictionary item");
        }

        const { after } = await upsertEntityTranslations(
          tx,
          "dict_item",
          inserted.id,
          input.translations,
          "label",
        );
        return { code: parent.code, item: inserted, translations: after };
      });

      await auditAndInvalidate(
        result.code,
        {
          before: null,
          after: toDictItemAuditSnapshot(result.item, result.translations),
          meta: { dictCode: result.code },
        },
        201,
      );
      return toDictItemDto(result.item, result.translations);
    },

    async updateItem(
      dictTypeId: number,
      itemId: number,
      input: UpdateDictItemInput,
    ): Promise<DictDataItemDto> {
      const result = await db.transaction(async (tx) => {
        const parent = await lockDictionary(tx, dictTypeId);

        const [lockedItem] = await tx
          .select()
          .from(schema.sysDictData)
          .where(
            and(eq(schema.sysDictData.id, itemId), eq(schema.sysDictData.dictTypeId, parent.id)),
          )
          .for("update")
          .limit(1);

        if (!lockedItem) {
          throw DomainError.notFound("errors.dictionaryItemNotFound");
        }

        const normalizedValue = input.value?.trim();
        await assertDictionaryValue(tx, parent, normalizedValue ?? lockedItem.value, lockedItem);
        if (input.isDefault) await clearOtherDefaults(tx, parent.id, lockedItem.id);

        const [saved] = await tx
          .update(schema.sysDictData)
          .set({
            ...(input.label !== undefined ? { label: input.label.trim() } : {}),
            ...(normalizedValue !== undefined ? { value: normalizedValue } : {}),
            ...(input.tagVariant !== undefined ? { tagVariant: input.tagVariant } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
            ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.remark !== undefined ? { remark: input.remark?.trim() || null } : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.sysDictData.id, lockedItem.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("errors.dictionaryItemNotFound");
        }

        const translations = await upsertEntityTranslations(
          tx,
          "dict_item",
          lockedItem.id,
          input.translations,
          "label",
        );
        return {
          code: parent.code,
          before: toDictItemAuditSnapshot(lockedItem, translations.before),
          item: saved,
          translations: translations.after,
        };
      });

      await auditAndInvalidate(result.code, {
        before: result.before,
        after: toDictItemAuditSnapshot(result.item, result.translations),
        meta: { dictCode: result.code },
      });
      return toDictItemDto(result.item, result.translations);
    },

    async removeItem(dictTypeId: number, itemId: number): Promise<{ deleted: true; id: number }> {
      const { code, before } = await db.transaction(async (tx) => {
        const parent = await lockDictionaryForDeletion(tx, dictTypeId);

        const [deleted] = await tx
          .delete(schema.sysDictData)
          .where(
            and(eq(schema.sysDictData.id, itemId), eq(schema.sysDictData.dictTypeId, parent.id)),
          )
          .returning();

        if (!deleted) {
          throw DomainError.notFound("errors.dictionaryItemNotFound");
        }

        const translations = await listEntityTranslations(tx, "dict_item", [itemId]);
        const before = toDictItemAuditSnapshot(
          deleted,
          getTranslationLabels(translations.get(String(itemId)), "label"),
        );
        await deleteByEntity(tx, "dict_item", itemId);
        return { code: parent.code, before };
      });

      await auditAndInvalidate(code, {
        before,
        after: null,
        meta: { dictCode: code },
      });
      return { deleted: true, id: itemId };
    },
  };
}

export type DictionaryService = ReturnType<typeof createDictionaryService>;
