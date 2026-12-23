import { createHash } from "node:crypto";

import { toolCacheMiddleware, type ToolCacheEntry } from "@tanstack/ai/middlewares";
import type { Redis } from "ioredis";

import type { AgentAuthContext } from "./registry";

const DEFAULT_TTL_MS = 15_000;

export function scopedToolCache(
  redis: Redis,
  prefix: string,
  agentId: string,
  auth: AgentAuthContext,
  toolNames: string[],
  onError: (cause: unknown) => void,
  ttlMs = DEFAULT_TTL_MS,
) {
  const scope = [
    agentId,
    auth.tenantId,
    auth.userId,
    auth.deptId,
    auth.deptPath,
    auth.apiKeyId,
    auth.impersonatedBy,
    auth.permissions,
    auth.dataScopes,
    auth.isSuperAdmin,
    auth.preferences,
  ];
  return toolCacheMiddleware({
    ttl: ttlMs,
    toolNames,
    keyFn: (name, args) =>
      prefix +
      "tools:" +
      createHash("sha256")
        .update(JSON.stringify([scope, name, args]))
        .digest("hex"),
    storage: {
      async getItem(key) {
        try {
          const value = await redis.get(key);
          if (value) return JSON.parse(value) as ToolCacheEntry;
        } catch (error) {
          onError(error);
        }
      },
      async setItem(key, entry) {
        await redis.set(key, JSON.stringify(entry), "PX", ttlMs).catch(onError);
      },
      async deleteItem(key) {
        await redis.del(key).catch(onError);
      },
    },
  });
}
