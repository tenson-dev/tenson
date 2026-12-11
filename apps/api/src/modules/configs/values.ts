import { type Database, schema } from "@workspace/db";
import {
  type PublicSettings,
  publicSettingsSchema,
  systemSettings,
} from "@workspace/shared/settings";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { createRedisJsonCache } from "../../lib/redis";
import {
  CONFIG_CACHE_GENERATION_KEY,
  CONFIG_PUBLIC_SETTINGS_CACHE_ID,
  REDIS_KEY_PREFIXES,
} from "../../lib/redis-namespaces";
import { systemConfigValueShape } from "./schema";

const configValueSchema = z.object(systemConfigValueShape);
export type ConfigValue = z.infer<typeof configValueSchema>;

const CONFIG_CACHE_TTL_SECONDS = 3600;
const MISSING_MANAGED_CONFIG = "missing" as const;

export function validateConfigValue(key: string, value: string): string {
  const definition = systemSettings.get(key);
  if (definition) {
    const result = definition.parseStored(value);
    if (!result.success) throw DomainError.badRequest("errors.managedConfigInvalidValue", { key });
    return definition.serialize(result.data);
  }
  return value;
}

export function configCacheKey(key: string): string {
  return `${REDIS_KEY_PREFIXES.config}${key.trim()}`;
}

export function createConfigValues(db: Database, redis: Redis) {
  const cache = createRedisJsonCache<ConfigValue | typeof MISSING_MANAGED_CONFIG | null>({
    redis,
    prefix: REDIS_KEY_PREFIXES.config,
    defaultTtlSeconds: CONFIG_CACHE_TTL_SECONDS,
    generationKey: CONFIG_CACHE_GENERATION_KEY,
    normalizeId: (key) => key.trim(),
    isValid(value, expectedKey): value is ConfigValue | typeof MISSING_MANAGED_CONFIG {
      if (value === MISSING_MANAGED_CONFIG) return systemSettings.get(expectedKey) !== undefined;
      const parsed = configValueSchema.safeParse(value);
      return parsed.success && parsed.data.configKey === expectedKey;
    },
    label: "configs",
  });

  const publicCache = createRedisJsonCache<PublicSettings>({
    redis,
    prefix: REDIS_KEY_PREFIXES.config,
    defaultTtlSeconds: CONFIG_CACHE_TTL_SECONDS,
    generationKey: CONFIG_CACHE_GENERATION_KEY,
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

  async function getByKey(key: string): Promise<ConfigValue | null> {
    const cached = await cache.getOrLoad(key, async (normalizedKey) => {
      const value = await queryValue(normalizedKey);
      if (value) return { value };
      // Unconfigured System Settings are routinely read on API requests. The registry bounds
      // these cache entries, and creating an override invalidates the cached absence.
      return systemSettings.get(normalizedKey)
        ? { value: MISSING_MANAGED_CONFIG }
        : { value: null, cache: false };
    });
    return cached === MISSING_MANAGED_CONFIG ? null : cached;
  }

  return {
    getByKey,
    queryValue,
    getPublic: (load: () => Promise<PublicSettings>) =>
      publicCache.getOrLoad(CONFIG_PUBLIC_SETTINGS_CACHE_ID, async () => ({ value: await load() })),
    invalidate(...keys: string[]) {
      const publicChanged = keys.some((key) => systemSettings.get(key)?.visibility === "public");
      return cache.invalidate(...keys, ...(publicChanged ? [CONFIG_PUBLIC_SETTINGS_CACHE_ID] : []));
    },
    flush: cache.flushPrefix,
  };
}

export type ConfigValues = ReturnType<typeof createConfigValues>;
