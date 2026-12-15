import type { Redis } from "ioredis";
import { vi } from "vitest";

import type { GenerationCommands } from "../../src/lib/redis-cache-generation";

// ioredis installs the Lua command on the shared client when the application's caches are created.
export function spyOnCacheInvalidation(redis: Redis) {
  return vi.spyOn(redis as GenerationCommands, "invalidateJsonCacheGeneration");
}
