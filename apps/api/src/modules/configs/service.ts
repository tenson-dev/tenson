import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import {
  isSensitiveKey,
  LOG_RETENTION_CONFIGS,
  LOG_RETENTION_DAYS_RANGE,
  REDACTED_VALUE,
} from "@workspace/shared";
import { and, asc, count, desc, eq, ilike, or } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import { createRedisJsonCache } from "../../lib/redis";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  type SystemConfigItemDto,
  type SystemConfigValueDto,
  systemConfigValueResponseSchema,
} from "./schema";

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

export const CONFIG_CACHE_PREFIX = REDIS_KEY_PREFIXES.config;
const CONFIG_CACHE_TTL_SECONDS = 3600;
const LOG_RETENTION_CONFIG_KEYS = new Set<string>(
  Object.values(LOG_RETENTION_CONFIGS).map(({ key }) => key),
);

function parseStrictInt(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

function validateConfigValue(key: string, value: string): void {
  const { min, max } = LOG_RETENTION_DAYS_RANGE;
  if (LOG_RETENTION_CONFIG_KEYS.has(key) && parseStrictInt(value, min, max) === null) {
    throw DomainError.badRequest("errors.configIntegerRange", { key, min, max });
  }
}

export function configCacheKey(key: string): string {
  return `${CONFIG_CACHE_PREFIX}${key.trim()}`;
}

function isValidCachedConfigValue(
  value: unknown,
  expectedConfigKey: string,
): value is SystemConfigValueDto {
  const parsed = systemConfigValueResponseSchema.safeParse(value);
  return parsed.success && parsed.data.configKey === expectedConfigKey;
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

export type ConfigValueSource = "payload" | "config" | "default";

export interface ResolvedIntConfig {
  readonly value: number;
  readonly source: ConfigValueSource;
}

interface ReadIntConfigOptions {
  readonly key: string;
  readonly min: number;
  readonly max: number;
}

export interface ResolveIntConfigOptions extends ReadIntConfigOptions {
  readonly defaultValue: number;
  readonly override?: number;
}

type StrictIntConfig =
  | { readonly source: "config"; readonly value: number }
  | { readonly source: "missing" }
  | { readonly source: "invalid" };

export interface ConfigRuntimeReader {
  getInt: (options: ResolveIntConfigOptions) => Promise<ResolvedIntConfig>;
  getStrictInt: (options: ReadIntConfigOptions) => Promise<StrictIntConfig>;
}

export function createConfigRuntimeReader(deps: {
  readonly db: Database;
  readonly redis?: Redis;
}): ConfigRuntimeReader {
  const { db, redis } = deps;
  const cache = redis
    ? createRedisJsonCache<SystemConfigValueDto | null>({
        redis,
        prefix: CONFIG_CACHE_PREFIX,
        defaultTtlSeconds: CONFIG_CACHE_TTL_SECONDS,
        normalizeId: (key) => key.trim(),
        isValid: isValidCachedConfigValue,
        label: "configs",
      })
    : null;

  async function queryConfigRow(normalizedKey: string): Promise<SystemConfigValueDto | null> {
    const [row] = await db
      .select({
        configKey: schema.sysConfigs.configKey,
        name: schema.sysConfigs.name,
        configValue: schema.sysConfigs.configValue,
        isBuiltin: schema.sysConfigs.isBuiltin,
      })
      .from(schema.sysConfigs)
      .where(eq(schema.sysConfigs.configKey, normalizedKey))
      .limit(1);
    return row ?? null;
  }

  async function loadRawConfigValue(rawKey: string): Promise<string | null> {
    const normalizedKey = rawKey.trim();
    if (!normalizedKey) return null;

    const record = cache
      ? await cache.getOrLoad(normalizedKey, async (key) => {
          const row = await queryConfigRow(key);
          return row ? { value: row } : { value: null, cache: false };
        })
      : await queryConfigRow(normalizedKey);

    return record?.configValue ?? null;
  }

  return {
    async getInt(options: ResolveIntConfigOptions): Promise<ResolvedIntConfig> {
      if (options.override !== undefined) {
        return { value: options.override, source: "payload" };
      }

      const rawValue = await loadRawConfigValue(options.key);
      if (rawValue !== null) {
        const parsed = Number.parseInt(rawValue.trim(), 10);
        if (Number.isInteger(parsed) && parsed >= options.min && parsed <= options.max) {
          return { value: parsed, source: "config" };
        }
      }

      return { value: options.defaultValue, source: "default" };
    },

    async getStrictInt({ key, min, max }: ReadIntConfigOptions): Promise<StrictIntConfig> {
      // Direct writes can bypass cache invalidation, so retention decisions use the current row.
      const row = await queryConfigRow(key.trim());
      if (!row) {
        return { source: "missing" };
      }
      const value = parseStrictInt(row.configValue, min, max);
      return value === null ? { source: "invalid" } : { source: "config", value };
    },
  };
}

export function createConfigService(db: Database, redis: Redis) {
  const configCache = createRedisJsonCache<SystemConfigValueDto>({
    redis,
    prefix: CONFIG_CACHE_PREFIX,
    defaultTtlSeconds: CONFIG_CACHE_TTL_SECONDS,
    normalizeId: (key) => key.trim(),
    isValid: isValidCachedConfigValue,
    label: "configs",
  });

  async function invalidateKeys(...keys: string[]): Promise<void> {
    await configCache.invalidate(...keys);
  }

  async function hydrateConfig(row: schema.SystemConfigRow): Promise<SystemConfigItemDto> {
    let updatedByName: string | null = null;
    if (row.updatedBy) {
      const [actor] = await db
        .select({ name: schema.sysUsers.name })
        .from(schema.sysUsers)
        .where(eq(schema.sysUsers.id, row.updatedBy))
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
      return configCache.getOrLoad(rawKey, async (normalizedKey) => {
        const [row] = await db
          .select({
            configKey: schema.sysConfigs.configKey,
            name: schema.sysConfigs.name,
            configValue: schema.sysConfigs.configValue,
            isBuiltin: schema.sysConfigs.isBuiltin,
          })
          .from(schema.sysConfigs)
          .where(eq(schema.sysConfigs.configKey, normalizedKey))
          .limit(1);

        if (!row) {
          throw DomainError.notFound("errors.configKeyNotFound", { key: normalizedKey });
        }

        return { value: row };
      });
    },

    async list(input: ListConfigsInput) {
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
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
            updatedByName: schema.sysUsers.name,
            createdAt: schema.sysConfigs.createdAt,
            updatedAt: schema.sysConfigs.updatedAt,
          })
          .from(schema.sysConfigs)
          .leftJoin(schema.sysUsers, eq(schema.sysConfigs.updatedBy, schema.sysUsers.id))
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
    ): Promise<SystemConfigItemDto> {
      const normalizedKey = input.configKey.trim();
      validateConfigValue(normalizedKey, input.configValue);
      const [existing] = await db
        .select({ id: schema.sysConfigs.id })
        .from(schema.sysConfigs)
        .where(eq(schema.sysConfigs.configKey, normalizedKey))
        .limit(1);

      if (existing) {
        throw DomainError.conflict("errors.configKeyExists", { key: normalizedKey });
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

      recordAuditDiff({ before: null, after: toConfigAuditSnapshot(created) });
      await invalidateKeys(created.configKey);
      return hydrateConfig(created);
    },

    async update(
      id: number,
      input: UpdateConfigInput,
      actorUserId: string | null,
    ): Promise<SystemConfigItemDto> {
      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysConfigs)
          .where(eq(schema.sysConfigs.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.configNotFound");
        }

        const nextKey = input.configKey !== undefined ? input.configKey.trim() : undefined;
        const isSensitiveConfig =
          isSensitiveKey(locked.configKey) || (nextKey !== undefined && isSensitiveKey(nextKey));
        // Emit redaction directive BEFORE any validation/conflict throws; never stored in payload.meta.
        recordAuditDiff({
          redaction: isSensitiveConfig
            ? { redactRequestFields: ["configValue"] }
            : { allowRequestFields: ["configValue"] },
        });

        if (locked.isBuiltin) {
          if (nextKey !== undefined && nextKey !== locked.configKey) {
            throw DomainError.conflict("errors.builtinConfigKeyLocked");
          }
          if (input.isBuiltin === false) {
            throw DomainError.conflict("errors.builtinConfigFlagLocked");
          }
        }

        if (nextKey !== undefined && nextKey !== locked.configKey) {
          const [duplicate] = await tx
            .select({ id: schema.sysConfigs.id })
            .from(schema.sysConfigs)
            .where(eq(schema.sysConfigs.configKey, nextKey))
            .limit(1);

          if (duplicate && duplicate.id !== locked.id) {
            throw DomainError.conflict("errors.configKeyExists", { key: nextKey });
          }
        }

        validateConfigValue(nextKey ?? locked.configKey, input.configValue ?? locked.configValue);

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
          throw DomainError.notFound("errors.configNotFound");
        }

        return { previous: locked, saved };
      });

      recordAuditDiff({
        before: toConfigAuditSnapshot(result.previous),
        after: toConfigAuditSnapshot(result.saved),
      });
      await invalidateKeys(result.previous.configKey, result.saved.configKey);
      return hydrateConfig(result.saved);
    },

    async remove(id: number): Promise<{ deleted: true; id: number }> {
      const removed = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysConfigs)
          .where(eq(schema.sysConfigs.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.configNotFound");
        }

        if (locked.isBuiltin) {
          throw DomainError.conflict("errors.builtinConfigProtected");
        }

        await tx.delete(schema.sysConfigs).where(eq(schema.sysConfigs.id, locked.id));
        return locked;
      });

      recordAuditDiff({ before: toConfigAuditSnapshot(removed), after: null });
      await invalidateKeys(removed.configKey);
      return { deleted: true, id };
    },

    async refreshCache(): Promise<{ clearedKeys: number }> {
      const clearedKeys = await configCache.flushPrefix();
      recordAuditDiff({ meta: { clearedKeys } });
      return { clearedKeys };
    },
  };
}

export type ConfigService = ReturnType<typeof createConfigService>;
