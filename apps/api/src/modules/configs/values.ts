import { type DbSelectable, schema } from "@tenson/db";
import {
  type PublicSettings,
  publicSettingsSchema,
  managedSettings,
} from "@tenson/shared/settings";
import { eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

import { createRedisJsonCache } from "../../lib/redis/client";
import {
  CONFIG_PUBLIC_SETTINGS_CACHE_ID,
  REDIS_CACHE_NAMESPACES,
} from "../../lib/redis/namespaces";
import { systemConfigValueShape } from "./schema";

const configValueSchema = z.object(systemConfigValueShape);
export type ConfigValue = z.infer<typeof configValueSchema>;

const CONFIG_CACHE_TTL_SECONDS = 3600;
const MISSING_MANAGED_CONFIG = "missing" as const;

export function configCacheKey(key: string): string {
  return `${REDIS_CACHE_NAMESPACES.config.prefix}${key.trim()}`;
}

export function createConfigValues(db: DbSelectable, redis: Redis) {
  const cache = createRedisJsonCache<ConfigValue | typeof MISSING_MANAGED_CONFIG | null>({
    redis,
    ...REDIS_CACHE_NAMESPACES.config,
    defaultTtlSeconds: CONFIG_CACHE_TTL_SECONDS,
    normalizeId: (key) => key.trim(),
    isValid(value, expectedKey): value is ConfigValue | typeof MISSING_MANAGED_CONFIG {
      if (value === MISSING_MANAGED_CONFIG) return managedSettings.get(expectedKey) !== undefined;
      const parsed = configValueSchema.safeParse(value);
      return parsed.success && parsed.data.configKey === expectedKey;
    },
    label: "configs",
  });

  const publicCache = createRedisJsonCache<PublicSettings>({
    redis,
    ...REDIS_CACHE_NAMESPACES.config,
    defaultTtlSeconds: CONFIG_CACHE_TTL_SECONDS,
    isValid: (value): value is PublicSettings => publicSettingsSchema.safeParse(value).success,
    label: "public-settings",
  });

  async function queryValue(key: string): Promise<ConfigValue | null> {
    const [row] = await db
      .select({
        configKey: schema.sysConfigs.configKey,
        name: schema.sysConfigs.name,
        configValue: schema.sysConfigs.configValue,
        isBuiltin: schema.sysConfigs.isBuiltin,
      })
      .from(schema.sysConfigs)
      .where(eq(schema.sysConfigs.configKey, key));
    return row ?? null;
  }

  async function queryValues(keys: readonly string[]): Promise<Map<string, ConfigValue>> {
    if (keys.length === 0) return new Map();
    const rows = await db
      .select({
        configKey: schema.sysConfigs.configKey,
        name: schema.sysConfigs.name,
        configValue: schema.sysConfigs.configValue,
        isBuiltin: schema.sysConfigs.isBuiltin,
      })
      .from(schema.sysConfigs)
      .where(inArray(schema.sysConfigs.configKey, [...new Set(keys)]));
    return new Map(rows.map((row) => [row.configKey, row]));
  }

  async function getByKey(key: string): Promise<ConfigValue | null> {
    const cached = await cache.getOrLoad(key, async (normalizedKey) => {
      const value = await queryValue(normalizedKey);
      if (value) return { value };
      // Unconfigured System Settings are routinely read on API requests. The registry bounds
      // these cache entries, and creating an override invalidates the cached absence.
      return managedSettings.get(normalizedKey)
        ? { value: MISSING_MANAGED_CONFIG }
        : { value: null, cache: false };
    });
    return cached === MISSING_MANAGED_CONFIG ? null : cached;
  }

  return {
    getByKey,
    queryValue,
    queryValues,
    getPublic: (load: () => Promise<PublicSettings>) =>
      publicCache.getOrLoad(CONFIG_PUBLIC_SETTINGS_CACHE_ID, async () => ({ value: await load() })),
    invalidate(...keys: string[]) {
      const publicChanged = keys.some((key) => managedSettings.get(key)?.visibility === "public");
      return cache.invalidate(...keys, ...(publicChanged ? [CONFIG_PUBLIC_SETTINGS_CACHE_ID] : []));
    },
    flush: cache.flushPrefix,
  };
}

export type ConfigValues = ReturnType<typeof createConfigValues>;
