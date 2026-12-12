import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import { type DictTagVariant, getBuiltinDictValues } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { and, asc, count, desc, eq, ilike, inArray, ne, or } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { createRedisJsonCache } from "../../lib/redis";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import { recordAuditDiff } from "../../middlewares/audit";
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
  type DictDataItemDto,
  type DictPublicItemDto,
  dictPublicItemSchema,
  type DictTranslations,
  type DictTypeItemDto,
} from "./schema";

function assertDictionaryValue(code: string, value: string) {
  const allowed = getBuiltinDictValues(code);
  if (allowed && !allowed.includes(value)) {
    throw DomainError.badRequest("errors.dictionaryValueUnsupported", {
      values: allowed.join(", "),
    });
  }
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

export const DICT_CACHE_PREFIX = REDIS_KEY_PREFIXES.dict;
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

export interface ListDictTypesInput {
  page: number;
  pageSize: number;
  keyword?: string;
  status?: "active" | "disabled";
  sortBy: "id" | "code" | "name" | "createdAt";
  sortOrder: "asc" | "desc";
}

export interface CreateDictTypeInput {
  code: string;
  name: string;
  status: "active" | "disabled";
  translations?: DictTranslations;
  remark?: string | null;
}

export interface UpdateDictTypeInput {
  name?: string;
  status?: "active" | "disabled";
  translations?: DictTranslations;
  remark?: string | null;
}

export interface CreateDictItemInput {
  label: string;
  value: string;
  tagVariant: DictTagVariant;
  sortOrder: number;
  isDefault: boolean;
  status: "active" | "disabled";
  translations?: DictTranslations;
  remark?: string | null;
}

export interface UpdateDictItemInput {
  label?: string;
  value?: string;
  tagVariant?: DictTagVariant;
  sortOrder?: number;
  isDefault?: boolean;
  status?: "active" | "disabled";
  translations?: DictTranslations;
  remark?: string | null;
}

export function createDictionaryService(db: Database, redis: Redis) {
  const dictCache = createRedisJsonCache<CachedDictItem[]>({
    redis,
    prefix: DICT_CACHE_PREFIX,
    defaultTtlSeconds: DICT_CACHE_TTL_SECONDS,
    normalizeId: (code) => code.trim().toLowerCase(),
    isValid: isValidCachedDictItems,
    label: "dictionaries",
  });

  async function invalidateCode(code: string): Promise<void> {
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
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
        conditions.push(
          or(
            ilike(sysDictTypes.name, pattern),
            ilike(sysDictTypes.code, pattern),
            matchesEntityTranslation(db, "dict_type", sysDictTypes.id, "name", input.keyword),
          ),
        );
      }
      if (input.status) {
        conditions.push(eq(schema.sysDictTypes.status, input.status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumns = {
        createdAt: sysDictTypes.createdAt,
        name: sysDictTypes.name,
        code: sysDictTypes.code,
        id: sysDictTypes.id,
      };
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
          : sortColumns[input.sortBy];
      const orderExpr = input.sortOrder === "desc" ? desc(sortColumn) : asc(sortColumn);

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysDictTypes).where(whereClause),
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
        total: Number(totalResult[0]?.total ?? 0),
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

      recordAuditDiff({ before: null, after: toDictTypeAuditSnapshot(created, translations) });
      await invalidateCode(created.code);
      return toDictTypeDto(created, translations, 0);
    },

    async updateType(id: number, input: UpdateDictTypeInput): Promise<DictTypeItemDto> {
      let beforeSnapshot: ReturnType<typeof toDictTypeAuditSnapshot> | null = null;
      const { saved, translations, itemCount } = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.dictionaryNotFound");
        }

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
        beforeSnapshot = toDictTypeAuditSnapshot(locked, translations.before);
        const [counts] = await tx
          .select({ itemCount: count() })
          .from(schema.sysDictData)
          .where(eq(schema.sysDictData.dictTypeId, saved.id));
        return { saved, translations: translations.after, itemCount: counts?.itemCount ?? 0 };
      });

      recordAuditDiff({
        before: beforeSnapshot,
        after: toDictTypeAuditSnapshot(saved, translations),
      });
      await invalidateCode(saved.code);
      return toDictTypeDto(saved, translations, itemCount);
    },

    async removeType(id: number): Promise<{ deleted: true; id: number }> {
      let beforeSnapshot: ReturnType<typeof toDictTypeAuditSnapshot> | null = null;
      const removedCode = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.dictionaryNotFound");
        }

        const [child] = await tx
          .select({ id: schema.sysDictData.id })
          .from(schema.sysDictData)
          .where(eq(schema.sysDictData.dictTypeId, locked.id))
          .limit(1);

        if (child) {
          throw DomainError.conflict("errors.dictionaryNotEmpty");
        }

        const translations = await listEntityTranslations(tx, "dict_type", [locked.id]);
        beforeSnapshot = toDictTypeAuditSnapshot(
          locked,
          getTranslationLabels(translations.get(String(locked.id)), "name"),
        );
        await deleteByEntity(tx, "dict_type", locked.id);
        await tx.delete(schema.sysDictTypes).where(eq(schema.sysDictTypes.id, locked.id));
        return locked.code;
      });

      recordAuditDiff({ before: beforeSnapshot, after: null });
      await invalidateCode(removedCode);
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
        const [parent] = await tx
          .select({ id: schema.sysDictTypes.id, code: schema.sysDictTypes.code })
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, dictTypeId))
          .for("update")
          .limit(1);

        if (!parent) {
          throw DomainError.notFound("errors.dictionaryNotFound");
        }

        const normalizedValue = input.value.trim();
        assertDictionaryValue(parent.code, normalizedValue);
        const [duplicate] = await tx
          .select({ id: schema.sysDictData.id })
          .from(schema.sysDictData)
          .where(
            and(
              eq(schema.sysDictData.dictTypeId, parent.id),
              eq(schema.sysDictData.value, normalizedValue),
            ),
          )
          .limit(1);

        if (duplicate) {
          throw DomainError.conflict("errors.dictionaryValueExists", { value: normalizedValue });
        }

        if (input.isDefault) {
          await tx
            .update(schema.sysDictData)
            .set({ isDefault: false, updatedAt: new Date() })
            .where(
              and(
                eq(schema.sysDictData.dictTypeId, parent.id),
                eq(schema.sysDictData.isDefault, true),
              ),
            );
        }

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

      recordAuditDiff({
        before: null,
        after: toDictItemAuditSnapshot(result.item, result.translations),
        meta: { dictCode: result.code },
      });
      await invalidateCode(result.code);
      return toDictItemDto(result.item, result.translations);
    },

    async updateItem(
      dictTypeId: number,
      itemId: number,
      input: UpdateDictItemInput,
    ): Promise<DictDataItemDto> {
      let beforeSnapshot: ReturnType<typeof toDictItemAuditSnapshot> | null = null;
      const result = await db.transaction(async (tx) => {
        const [parent] = await tx
          .select({ id: schema.sysDictTypes.id, code: schema.sysDictTypes.code })
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, dictTypeId))
          .for("update")
          .limit(1);

        if (!parent) {
          throw DomainError.notFound("errors.dictionaryNotFound");
        }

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
        assertDictionaryValue(parent.code, normalizedValue ?? lockedItem.value);
        if (normalizedValue !== undefined && normalizedValue !== lockedItem.value) {
          const [duplicate] = await tx
            .select({ id: schema.sysDictData.id })
            .from(schema.sysDictData)
            .where(
              and(
                eq(schema.sysDictData.dictTypeId, parent.id),
                eq(schema.sysDictData.value, normalizedValue),
              ),
            )
            .limit(1);
          if (duplicate && duplicate.id !== lockedItem.id) {
            throw DomainError.conflict("errors.dictionaryValueExists", { value: normalizedValue });
          }
        }

        if (input.isDefault === true) {
          await tx
            .update(schema.sysDictData)
            .set({ isDefault: false, updatedAt: new Date() })
            .where(
              and(
                eq(schema.sysDictData.dictTypeId, parent.id),
                eq(schema.sysDictData.isDefault, true),
                ne(schema.sysDictData.id, lockedItem.id),
              ),
            );
        }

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
        beforeSnapshot = toDictItemAuditSnapshot(lockedItem, translations.before);
        return { code: parent.code, item: saved, translations: translations.after };
      });

      recordAuditDiff({
        before: beforeSnapshot,
        after: toDictItemAuditSnapshot(result.item, result.translations),
        meta: { dictCode: result.code },
      });
      await invalidateCode(result.code);
      return toDictItemDto(result.item, result.translations);
    },

    async removeItem(dictTypeId: number, itemId: number): Promise<{ deleted: true; id: number }> {
      let beforeSnapshot: ReturnType<typeof toDictItemAuditSnapshot> | null = null;
      const removedCode = await db.transaction(async (tx) => {
        const [parent] = await tx
          .select({ id: schema.sysDictTypes.id, code: schema.sysDictTypes.code })
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, dictTypeId))
          .for("update")
          .limit(1);

        if (!parent) {
          throw DomainError.notFound("errors.dictionaryNotFound");
        }

        const deleted = await tx
          .delete(schema.sysDictData)
          .where(
            and(eq(schema.sysDictData.id, itemId), eq(schema.sysDictData.dictTypeId, parent.id)),
          )
          .returning();

        if (deleted.length === 0 || !deleted[0]) {
          throw DomainError.notFound("errors.dictionaryItemNotFound");
        }

        const translations = await listEntityTranslations(tx, "dict_item", [itemId]);
        beforeSnapshot = toDictItemAuditSnapshot(
          deleted[0],
          getTranslationLabels(translations.get(String(itemId)), "label"),
        );
        await deleteByEntity(tx, "dict_item", itemId);
        return parent.code;
      });

      recordAuditDiff({
        before: beforeSnapshot,
        after: null,
        meta: { dictCode: removedCode },
      });
      await invalidateCode(removedCode);
      return { deleted: true, id: itemId };
    },
  };
}

export type DictionaryService = ReturnType<typeof createDictionaryService>;
