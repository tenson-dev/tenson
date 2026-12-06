import { type Database, schema } from "@workspace/db";
import { isSensitiveKey, REDACTED_VALUE } from "@workspace/shared";
import { and, asc, count, desc, eq, ilike, or } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import { deleteRedisKeysByPrefix } from "../../lib/redis";
import type { AuditDiffRecorder } from "../../middlewares/audit";
import type { SystemConfigItemDto, SystemConfigValueDto } from "./schema";

function toConfigAuditSnapshot(row: {
  id: number;
  configKey: string;
  name: string;
  configValue: string;
  isBuiltin: boolean;
  remark: string | null;
}) {
  return {
    id: row.id,
    configKey: row.configKey,
    name: row.name,
    configValue: isSensitiveKey(row.configKey) ? REDACTED_VALUE : row.configValue,
    isBuiltin: row.isBuiltin,
    remark: row.remark,
  };
}

export const CONFIG_CACHE_PREFIX = "config:key:";
const CONFIG_CACHE_TTL_SECONDS = 3600;

export function configCacheKey(key: string): string {
  return `${CONFIG_CACHE_PREFIX}${key.trim()}`;
}

function isValidCachedConfigValue(value: unknown): value is SystemConfigValueDto {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<SystemConfigValueDto>;
  return (
    typeof candidate.configKey === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.configValue === "string" &&
    typeof candidate.isBuiltin === "boolean"
  );
}

export interface ListConfigsInput {
  page: number;
  pageSize: number;
  keyword?: string;
  isBuiltin?: boolean;
  sortBy: "id" | "configKey" | "name" | "updatedAt";
  sortOrder: "asc" | "desc";
}

export interface CreateConfigInput {
  configKey: string;
  name: string;
  configValue: string;
  isBuiltin: boolean;
  remark?: string | null;
}

export interface UpdateConfigInput {
  configKey?: string;
  name?: string;
  configValue?: string;
  isBuiltin?: boolean;
  remark?: string | null;
}

export function createConfigService(db: Database, redis: Redis) {
  async function invalidateKeys(...keys: string[]): Promise<void> {
    const uniqueKeys = [...new Set(keys.map((key) => configCacheKey(key)))];
    if (uniqueKeys.length > 0) {
      await redis.del(...uniqueKeys);
    }
  }

  async function hydrateConfig(row: schema.SystemConfigRow): Promise<SystemConfigItemDto> {
    let updatedByName: string | null = null;
    if (row.updatedBy) {
      const [actor] = await db
        .select({ name: schema.user.name })
        .from(schema.user)
        .where(eq(schema.user.id, row.updatedBy))
        .limit(1);
      updatedByName = actor?.name ?? null;
    }

    return {
      id: row.id,
      configKey: row.configKey,
      name: row.name,
      configValue: row.configValue,
      isBuiltin: row.isBuiltin,
      remark: row.remark,
      updatedBy: row.updatedBy,
      updatedByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  return {
    async getByKey(rawKey: string): Promise<SystemConfigValueDto> {
      const key = rawKey.trim();
      const cacheKey = configCacheKey(key);
      const cached = await redis.get(cacheKey);
      if (cached !== null) {
        try {
          const parsed: unknown = JSON.parse(cached);
          if (isValidCachedConfigValue(parsed)) {
            return parsed;
          }
        } catch {
          // Corrupted cache entry: recompute from PostgreSQL below.
        }
      }

      const [row] = await db
        .select({
          configKey: schema.sysConfigs.configKey,
          name: schema.sysConfigs.name,
          configValue: schema.sysConfigs.configValue,
          isBuiltin: schema.sysConfigs.isBuiltin,
        })
        .from(schema.sysConfigs)
        .where(eq(schema.sysConfigs.configKey, key))
        .limit(1);

      if (!row) {
        throw DomainError.notFound(`系统参数「${key}」不存在`);
      }

      await redis.set(cacheKey, JSON.stringify(row), "EX", CONFIG_CACHE_TTL_SECONDS);
      return row;
    },

    async list(input: ListConfigsInput) {
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = `%${input.keyword.trim()}%`;
        conditions.push(
          or(ilike(schema.sysConfigs.name, pattern), ilike(schema.sysConfigs.configKey, pattern)),
        );
      }
      if (input.isBuiltin !== undefined) {
        conditions.push(eq(schema.sysConfigs.isBuiltin, input.isBuiltin));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const sortColumn =
        input.sortBy === "updatedAt"
          ? schema.sysConfigs.updatedAt
          : input.sortBy === "name"
            ? schema.sysConfigs.name
            : input.sortBy === "configKey"
              ? schema.sysConfigs.configKey
              : schema.sysConfigs.id;
      const orderExpr = input.sortOrder === "desc" ? desc(sortColumn) : asc(sortColumn);

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysConfigs).where(whereClause),
        db
          .select({
            id: schema.sysConfigs.id,
            configKey: schema.sysConfigs.configKey,
            name: schema.sysConfigs.name,
            configValue: schema.sysConfigs.configValue,
            isBuiltin: schema.sysConfigs.isBuiltin,
            remark: schema.sysConfigs.remark,
            updatedBy: schema.sysConfigs.updatedBy,
            updatedByName: schema.user.name,
            createdAt: schema.sysConfigs.createdAt,
            updatedAt: schema.sysConfigs.updatedAt,
          })
          .from(schema.sysConfigs)
          .leftJoin(schema.user, eq(schema.sysConfigs.updatedBy, schema.user.id))
          .where(whereClause)
          .orderBy(orderExpr, asc(schema.sysConfigs.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id,
          configKey: row.configKey,
          name: row.name,
          configValue: row.configValue,
          isBuiltin: row.isBuiltin,
          remark: row.remark,
          updatedBy: row.updatedBy,
          updatedByName: row.updatedByName ?? null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
        total: Number(totalResult[0]?.total ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async create(
      input: CreateConfigInput,
      actorUserId: string | null,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<SystemConfigItemDto> {
      const normalizedKey = input.configKey.trim();
      const [existing] = await db
        .select({ id: schema.sysConfigs.id })
        .from(schema.sysConfigs)
        .where(eq(schema.sysConfigs.configKey, normalizedKey))
        .limit(1);

      if (existing) {
        throw DomainError.conflict(`系统参数键「${normalizedKey}」已存在`);
      }

      const [created] = await db
        .insert(schema.sysConfigs)
        .values({
          configKey: normalizedKey,
          name: input.name.trim(),
          configValue: input.configValue,
          isBuiltin: input.isBuiltin,
          remark: input.remark?.trim() || null,
          updatedBy: actorUserId,
        })
        .returning();

      if (!created) {
        throw new Error("Failed to insert system config");
      }

      await invalidateKeys(created.configKey);
      onAuditDiff?.({ before: null, after: toConfigAuditSnapshot(created) });
      return hydrateConfig(created);
    },

    async update(
      id: number,
      input: UpdateConfigInput,
      actorUserId: string | null,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<SystemConfigItemDto> {
      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysConfigs)
          .where(eq(schema.sysConfigs.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("系统参数不存在");
        }

        const nextKey = input.configKey !== undefined ? input.configKey.trim() : undefined;
        const isSensitiveConfig =
          isSensitiveKey(locked.configKey) || (nextKey !== undefined && isSensitiveKey(nextKey));
        // Emit redaction directive BEFORE any validation/conflict throws; never stored in payload.meta.
        onAuditDiff?.({
          redaction: isSensitiveConfig
            ? { redactRequestFields: ["configValue"] }
            : { allowRequestFields: ["configValue"] },
        });

        if (locked.isBuiltin) {
          if (nextKey !== undefined && nextKey !== locked.configKey) {
            throw DomainError.conflict("内置系统参数禁止修改参数键");
          }
          if (input.isBuiltin === false) {
            throw DomainError.conflict("内置系统参数禁止取消内置标识");
          }
        }

        if (nextKey !== undefined && nextKey !== locked.configKey) {
          const [duplicate] = await tx
            .select({ id: schema.sysConfigs.id })
            .from(schema.sysConfigs)
            .where(eq(schema.sysConfigs.configKey, nextKey))
            .limit(1);

          if (duplicate && duplicate.id !== locked.id) {
            throw DomainError.conflict(`系统参数键「${nextKey}」已存在`);
          }
        }

        const [saved] = await tx
          .update(schema.sysConfigs)
          .set({
            ...(nextKey !== undefined ? { configKey: nextKey } : {}),
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.configValue !== undefined ? { configValue: input.configValue } : {}),
            ...(input.isBuiltin !== undefined ? { isBuiltin: input.isBuiltin } : {}),
            ...(input.remark !== undefined ? { remark: input.remark?.trim() || null } : {}),
            updatedBy: actorUserId,
            updatedAt: new Date(),
          })
          .where(eq(schema.sysConfigs.id, locked.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("系统参数不存在");
        }

        return { previous: locked, saved };
      });

      await invalidateKeys(result.previous.configKey, result.saved.configKey);
      onAuditDiff?.({
        before: toConfigAuditSnapshot(result.previous),
        after: toConfigAuditSnapshot(result.saved),
      });
      return hydrateConfig(result.saved);
    },

    async remove(
      id: number,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<{ deleted: true; id: number }> {
      const removed = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysConfigs)
          .where(eq(schema.sysConfigs.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("系统参数不存在");
        }

        if (locked.isBuiltin) {
          throw DomainError.conflict("内置系统参数受保护，禁止删除");
        }

        await tx.delete(schema.sysConfigs).where(eq(schema.sysConfigs.id, locked.id));
        return locked;
      });

      await invalidateKeys(removed.configKey);
      onAuditDiff?.({ before: toConfigAuditSnapshot(removed), after: null });
      return { deleted: true, id };
    },

    async refreshCache(): Promise<{ clearedKeys: number }> {
      const clearedKeys = await deleteRedisKeysByPrefix(redis, CONFIG_CACHE_PREFIX);
      return { clearedKeys };
    },
  };
}

export type ConfigService = ReturnType<typeof createConfigService>;
