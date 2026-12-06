import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import { DICT_TAG_VARIANT_VALUES, type DictTagVariant } from "@workspace/shared";
import { and, asc, count, desc, eq, ilike, inArray, ne, or } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import { createRedisJsonCache } from "../../lib/redis";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import type { AuditDiffRecorder } from "../../middlewares/audit";
import type { DictDataItemDto, DictPublicItemDto, DictTypeItemDto } from "./schema";

function toDictTypeAuditSnapshot(row: schema.DictTypeRow) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    remark: row.remark,
  };
}

function toDictItemAuditSnapshot(row: schema.DictItemRow) {
  return {
    id: row.id,
    dictTypeId: row.dictTypeId,
    label: row.label,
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
const VALID_TAG_VARIANTS = new Set<string>(DICT_TAG_VARIANT_VALUES);

export function dictTypeCacheKey(code: string): string {
  return `${DICT_CACHE_PREFIX}${code.trim().toLowerCase()}`;
}

function toDictItemDto(row: schema.DictItemRow): DictDataItemDto {
  return {
    id: row.id,
    dictTypeId: row.dictTypeId,
    label: row.label,
    value: row.value,
    tagVariant: row.tagVariant,
    sortOrder: row.sortOrder,
    isDefault: row.isDefault,
    status: row.status,
    remark: row.remark,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isValidPublicItemArray(value: unknown): value is DictPublicItemDto[] {
  if (!Array.isArray(value)) return false;
  return value.every((item) => {
    if (typeof item !== "object" || item === null) return false;
    const candidate = item as Partial<DictPublicItemDto>;
    return (
      typeof candidate.label === "string" &&
      typeof candidate.value === "string" &&
      typeof candidate.tagVariant === "string" &&
      VALID_TAG_VARIANTS.has(candidate.tagVariant) &&
      typeof candidate.sortOrder === "number" &&
      Number.isInteger(candidate.sortOrder) &&
      typeof candidate.isDefault === "boolean"
    );
  });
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
  remark?: string | null;
}

export interface UpdateDictTypeInput {
  name?: string;
  status?: "active" | "disabled";
  remark?: string | null;
}

export interface CreateDictItemInput {
  label: string;
  value: string;
  tagVariant: DictTagVariant;
  sortOrder: number;
  isDefault: boolean;
  status: "active" | "disabled";
  remark?: string | null;
}

export interface UpdateDictItemInput {
  label?: string;
  value?: string;
  tagVariant?: DictTagVariant;
  sortOrder?: number;
  isDefault?: boolean;
  status?: "active" | "disabled";
  remark?: string | null;
}

export function createDictionaryService(db: Database, redis: Redis) {
  const dictCache = createRedisJsonCache<DictPublicItemDto[]>({
    redis,
    prefix: DICT_CACHE_PREFIX,
    defaultTtlSeconds: DICT_CACHE_TTL_SECONDS,
    normalizeId: (code) => code.trim().toLowerCase(),
    isValid: isValidPublicItemArray,
    label: "dictionaries",
  });

  async function invalidateCode(code: string): Promise<void> {
    await dictCache.invalidate(code);
  }

  async function hydrateDictTypes(rows: schema.DictTypeRow[]): Promise<DictTypeItemDto[]> {
    if (rows.length === 0) return [];
    const typeIds = rows.map((row) => row.id);
    const counts = await db
      .select({
        dictTypeId: schema.sysDictData.dictTypeId,
        itemCount: count(schema.sysDictData.id),
      })
      .from(schema.sysDictData)
      .where(inArray(schema.sysDictData.dictTypeId, typeIds))
      .groupBy(schema.sysDictData.dictTypeId);

    const countByType = new Map<number, number>();
    for (const row of counts) {
      countByType.set(row.dictTypeId, Number(row.itemCount));
    }

    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      status: row.status,
      remark: row.remark,
      itemCount: countByType.get(row.id) ?? 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  return {
    async getActiveItemsByCode(
      rawCode: string,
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

        return { value: rows };
      });

      return { code, items };
    },

    async listTypes(input: ListDictTypesInput) {
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
        conditions.push(
          or(ilike(schema.sysDictTypes.name, pattern), ilike(schema.sysDictTypes.code, pattern)),
        );
      }
      if (input.status) {
        conditions.push(eq(schema.sysDictTypes.status, input.status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumn =
        input.sortBy === "createdAt"
          ? schema.sysDictTypes.createdAt
          : input.sortBy === "name"
            ? schema.sysDictTypes.name
            : input.sortBy === "code"
              ? schema.sysDictTypes.code
              : schema.sysDictTypes.id;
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

    async createType(
      input: CreateDictTypeInput,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<DictTypeItemDto> {
      const normalizedCode = input.code.trim().toLowerCase();
      const [existing] = await db
        .select({ id: schema.sysDictTypes.id })
        .from(schema.sysDictTypes)
        .where(eq(schema.sysDictTypes.code, normalizedCode))
        .limit(1);

      if (existing) {
        throw DomainError.conflict(`字典编码「${normalizedCode}」已存在`);
      }

      const [created] = await db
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

      await invalidateCode(created.code);
      onAuditDiff?.({ before: null, after: toDictTypeAuditSnapshot(created) });
      return {
        id: created.id,
        code: created.code,
        name: created.name,
        status: created.status,
        remark: created.remark,
        itemCount: 0,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };
    },

    async updateType(
      id: number,
      input: UpdateDictTypeInput,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<DictTypeItemDto> {
      let beforeSnapshot: ReturnType<typeof toDictTypeAuditSnapshot> | null = null;
      const updated = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("字典不存在");
        }

        beforeSnapshot = toDictTypeAuditSnapshot(locked);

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
          throw DomainError.notFound("字典不存在");
        }
        return saved;
      });

      await invalidateCode(updated.code);
      onAuditDiff?.({ before: beforeSnapshot, after: toDictTypeAuditSnapshot(updated) });
      const hydrated = await hydrateDictTypes([updated]);
      return hydrated[0]!;
    },

    async removeType(
      id: number,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ deleted: true; id: number }> {
      let beforeSnapshot: ReturnType<typeof toDictTypeAuditSnapshot> | null = null;
      const removedCode = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("字典不存在");
        }

        const [child] = await tx
          .select({ id: schema.sysDictData.id })
          .from(schema.sysDictData)
          .where(eq(schema.sysDictData.dictTypeId, locked.id))
          .limit(1);

        if (child) {
          throw DomainError.conflict("该字典下仍存在字典项，请先删除全部字典项后再删除");
        }

        beforeSnapshot = toDictTypeAuditSnapshot(locked);
        await tx.delete(schema.sysDictTypes).where(eq(schema.sysDictTypes.id, locked.id));
        return locked.code;
      });

      await invalidateCode(removedCode);
      onAuditDiff?.({ before: beforeSnapshot, after: null });
      return { deleted: true, id };
    },

    async refreshCache(onAuditDiff?: AuditDiffRecorder): Promise<{ clearedKeys: number }> {
      const clearedKeys = await dictCache.flushPrefix();
      onAuditDiff?.({ meta: { clearedKeys } });
      return { clearedKeys };
    },

    async listItems(dictTypeId: number): Promise<DictDataItemDto[]> {
      const [dictType] = await db
        .select({ id: schema.sysDictTypes.id })
        .from(schema.sysDictTypes)
        .where(eq(schema.sysDictTypes.id, dictTypeId))
        .limit(1);

      if (!dictType) {
        throw DomainError.notFound("字典不存在");
      }

      const rows = await db
        .select()
        .from(schema.sysDictData)
        .where(eq(schema.sysDictData.dictTypeId, dictTypeId))
        .orderBy(asc(schema.sysDictData.sortOrder), asc(schema.sysDictData.id));

      return rows.map(toDictItemDto);
    },

    async createItem(
      dictTypeId: number,
      input: CreateDictItemInput,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<DictDataItemDto> {
      const result = await db.transaction(async (tx) => {
        const [parent] = await tx
          .select({ id: schema.sysDictTypes.id, code: schema.sysDictTypes.code })
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, dictTypeId))
          .for("update")
          .limit(1);

        if (!parent) {
          throw DomainError.notFound("字典不存在");
        }

        const normalizedValue = input.value.trim();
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
          throw DomainError.conflict(`字典值「${normalizedValue}」在当前字典下已存在`);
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

        return { code: parent.code, item: inserted };
      });

      await invalidateCode(result.code);
      onAuditDiff?.({
        before: null,
        after: toDictItemAuditSnapshot(result.item),
        meta: { dictCode: result.code },
      });
      return toDictItemDto(result.item);
    },

    async updateItem(
      dictTypeId: number,
      itemId: number,
      input: UpdateDictItemInput,
      onAuditDiff?: AuditDiffRecorder,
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
          throw DomainError.notFound("字典不存在");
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
          throw DomainError.notFound("字典项不存在");
        }

        beforeSnapshot = toDictItemAuditSnapshot(lockedItem);

        const normalizedValue = input.value !== undefined ? input.value.trim() : undefined;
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
            throw DomainError.conflict(`字典值「${normalizedValue}」在当前字典下已存在`);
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
          throw DomainError.notFound("字典项不存在");
        }

        return { code: parent.code, item: saved };
      });

      await invalidateCode(result.code);
      onAuditDiff?.({
        before: beforeSnapshot,
        after: toDictItemAuditSnapshot(result.item),
        meta: { dictCode: result.code },
      });
      return toDictItemDto(result.item);
    },

    async removeItem(
      dictTypeId: number,
      itemId: number,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ deleted: true; id: number }> {
      let beforeSnapshot: ReturnType<typeof toDictItemAuditSnapshot> | null = null;
      const removedCode = await db.transaction(async (tx) => {
        const [parent] = await tx
          .select({ id: schema.sysDictTypes.id, code: schema.sysDictTypes.code })
          .from(schema.sysDictTypes)
          .where(eq(schema.sysDictTypes.id, dictTypeId))
          .for("update")
          .limit(1);

        if (!parent) {
          throw DomainError.notFound("字典不存在");
        }

        const deleted = await tx
          .delete(schema.sysDictData)
          .where(
            and(eq(schema.sysDictData.id, itemId), eq(schema.sysDictData.dictTypeId, parent.id)),
          )
          .returning();

        if (deleted.length === 0 || !deleted[0]) {
          throw DomainError.notFound("字典项不存在");
        }

        beforeSnapshot = toDictItemAuditSnapshot(deleted[0]);
        return parent.code;
      });

      await invalidateCode(removedCode);
      onAuditDiff?.({
        before: beforeSnapshot,
        after: null,
        meta: { dictCode: removedCode },
      });
      return { deleted: true, id: itemId };
    },
  };
}

export type DictionaryService = ReturnType<typeof createDictionaryService>;
