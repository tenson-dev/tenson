import { createHmac } from "node:crypto";

import { ERROR_CODES } from "@workspace/shared";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";

// Blocked attempts leave the deadline untouched so the User can recover even
// while another client continues to submit requests for the same username.
const updateAttempt = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local lockedUntil = tonumber(redis.call('HGET', KEYS[1], 'until')) or 0
if lockedUntil > now then
  return lockedUntil - now
end
if ARGV[1] == 'failure' then
  local failures = redis.call('HINCRBY', KEYS[1], 'failures', 1)
  local delay = 0
  if failures >= 5 then
    delay = math.min(900000, 30000 * 2 ^ math.min(5, failures - 5))
    redis.call('HSET', KEYS[1], 'until', now + delay)
  end
  redis.call('PEXPIRE', KEYS[1], delay + 900000)
elseif ARGV[1] == 'success' then
  redis.call('DEL', KEYS[1])
end
return 0
`;

export function createLoginLockout(redis: Redis, secret: string) {
  const key = (username: string) =>
    REDIS_KEY_PREFIXES.rateLimit +
    "login-user:" +
    createHmac("sha256", secret).update(username.trim().toLowerCase()).digest("hex");

  return {
    async attempt(username: string, result: "check" | "failure" | "success"): Promise<number> {
      try {
        return Number(await redis.eval(updateAttempt, 1, key(username), result));
      } catch (cause) {
        throw new DomainError(
          503,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          "errors.signInUnavailable",
          undefined,
          { cause },
        );
      }
    },
    async unlock(username: string): Promise<void> {
      await redis.del(key(username));
    },
  };
}

export type LoginLockout = ReturnType<typeof createLoginLockout>;
