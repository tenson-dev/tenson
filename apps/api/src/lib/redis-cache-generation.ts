import type { Redis } from "ioredis";

type Generations = [write: string, flush: string];
type CacheLookup = [raw: string | null, ...generations: Generations];

export interface GenerationCommands extends Redis {
  readJsonCacheGeneration: (cacheKey: string, generationKey: string) => Promise<CacheLookup>;
  fillJsonCacheGeneration: (
    cacheKey: string,
    generationKey: string,
    writeGeneration: string,
    flushGeneration: string,
    payload: string,
    ttl: number,
  ) => Promise<number>;
  invalidateJsonCacheGeneration: (
    numberOfKeys: number,
    generationKey: string,
    ...cacheKeys: string[]
  ) => Promise<number>;
}

export function createRedisCacheGeneration(redis: Redis, generationKey: string) {
  const client = redis as GenerationCommands;
  if (!client.readJsonCacheGeneration) {
    redis.defineCommand("readJsonCacheGeneration", {
      numberOfKeys: 2,
      lua: `
        return {
          redis.call('GET', KEYS[1]),
          redis.call('HGET', KEYS[2], 'write') or '0',
          redis.call('HGET', KEYS[2], 'flush') or '0'
        }
      `,
    });
    redis.defineCommand("fillJsonCacheGeneration", {
      numberOfKeys: 2,
      lua: `
        if (redis.call('HGET', KEYS[2], 'write') or '0') ~= ARGV[1] or
           (redis.call('HGET', KEYS[2], 'flush') or '0') ~= ARGV[2] then
          return 0
        end
        redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
        return 1
      `,
    });
    redis.defineCommand("invalidateJsonCacheGeneration", {
      lua: `
        redis.call('HINCRBY', KEYS[1], 'write', 1)
        return redis.call('UNLINK', unpack(KEYS, 2))
      `,
    });
  }
  return {
    read: (key: string) => client.readJsonCacheGeneration(key, generationKey),
    fill: async (key: string, [write, flush]: Generations, value: unknown, ttl: number) => {
      await client.fillJsonCacheGeneration(
        key,
        generationKey,
        write,
        flush,
        JSON.stringify({ generation: flush, value }),
        ttl,
      );
    },
    invalidate: (keys: string[]) =>
      client.invalidateJsonCacheGeneration(keys.length + 1, generationKey, ...keys),
    advanceFlush: () => redis.hincrby(generationKey, "flush", 1),
  };
}

export type RedisCacheGenerations = Generations;
