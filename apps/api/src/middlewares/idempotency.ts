import { createHash, randomUUID } from "node:crypto";

import { ERROR_CODES, redactSensitiveData, redactSensitiveText } from "@tenson/shared";
import { SUPPORTED_LOCALES } from "@tenson/shared/i18n";
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Redis } from "ioredis";
import { z } from "zod";

import { jsonHttpError } from "../lib/errors";
import { getRequestPreferences } from "../lib/http/i18n";
import { type AppBindings, resolveActorScopeKey } from "../lib/http/openapi";
import { logger } from "../lib/infra/observability";
import { REDIS_KEY_PREFIXES } from "../lib/redis/namespaces";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,128}$/;
const MAX_IDEMPOTENCY_REQUEST_BYTES = 262_144; // 256 KiB
const MAX_IDEMPOTENCY_RESPONSE_BYTES = 524_288; // 512 KiB

/**
 * Atomic compare-and-delete: releases the pending lock ONLY if its stored JSON still matches
 * this request's `lockToken`, preventing a slow request from deleting a successor's lock.
 */
const RELEASE_LOCK_IF_OWNED_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

/**
 * Atomic compare-and-swap: upgrades the pending lock to `completed` ONLY if this request still
 * owns the lock token.
 */
const COMMIT_COMPLETED_IF_OWNED_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  redis.call("SET", KEYS[1], ARGV[2], "EX", tonumber(ARGV[3]))
  return 1
end
return 0
`;

const pendingIdempotencyRecordSchema = z.object({
  state: z.literal("pending"),
  lockToken: z.string(),
  bodyHash: z.string(),
});

const completedIdempotencyRecordSchema = z.object({
  state: z.literal("completed"),
  bodyHash: z.string(),
  status: z.number(),
  contentType: z.string(),
  contentLanguage: z.string().optional(),
  cacheControl: z.string().optional(),
  body: z.union([z.string(), z.record(z.enum(SUPPORTED_LOCALES), z.string())]),
});

const idempotencyRecordSchema = z.discriminatedUnion("state", [
  pendingIdempotencyRecordSchema,
  completedIdempotencyRecordSchema,
]);

type PendingIdempotencyRecord = z.infer<typeof pendingIdempotencyRecordSchema>;
type CompletedIdempotencyRecord = z.infer<typeof completedIdempotencyRecordSchema>;
type IdempotencyRecord = z.infer<typeof idempotencyRecordSchema>;

interface IdempotencyRedis extends Redis {
  idempotencyReleaseLock?: (key: string, expectedPendingJson: string) => Promise<number>;
  idempotencyCommitCompleted?: (
    key: string,
    expectedPendingJson: string,
    completedJson: string,
    ttlSeconds: string,
  ) => Promise<number>;
}

export interface CreateIdempotencyMiddlewareOptions {
  redis: Redis;
  maxRequestBytes?: number;
  pendingTtlSeconds?: number;
  completedTtlSeconds?: number;
}

function parseIdempotencyRecord(raw: string): IdempotencyRecord | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = idempotencyRecordSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

async function readBoundedBodyHash(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly bodyHash: string }
  | { readonly ok: false; readonly reason: "too_large" | "unreadable" }
> {
  const hash = createHash("sha256");
  if (!request.body) {
    return { ok: true, bodyHash: hash.digest("hex") };
  }
  const reader = request.body.getReader();
  let totalBytes = 0;
  let streamDone = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          // Do not await cancel() on a teed Request.clone() branch, which waits for any in-flight
          // upstream pull() on the peer branch before resolving.
          void reader.cancel().catch(() => undefined);
          return { ok: false, reason: "too_large" };
        }
        hash.update(value);
      }
    }
    reader.releaseLock();
    return { ok: true, bodyHash: hash.digest("hex") };
  } catch {
    if (!streamDone) {
      await reader.cancel().catch(() => undefined);
    } else {
      reader.releaseLock();
    }
    return { ok: false, reason: "unreadable" };
  }
}

export function createIdempotencyMiddleware(
  options: CreateIdempotencyMiddlewareOptions,
): MiddlewareHandler<AppBindings> {
  const maxRequestBytes = options.maxRequestBytes ?? MAX_IDEMPOTENCY_REQUEST_BYTES;
  const pendingTtlSeconds = Math.max(5, options.pendingTtlSeconds ?? 30);
  const completedTtlSeconds = Math.max(10, options.completedTtlSeconds ?? 300);
  const cmdRedis = options.redis as IdempotencyRedis;

  if (typeof options.redis.defineCommand === "function") {
    if (typeof cmdRedis.idempotencyReleaseLock !== "function") {
      options.redis.defineCommand("idempotencyReleaseLock", {
        numberOfKeys: 1,
        lua: RELEASE_LOCK_IF_OWNED_LUA,
      });
    }
    if (typeof cmdRedis.idempotencyCommitCompleted !== "function") {
      options.redis.defineCommand("idempotencyCommitCompleted", {
        numberOfKeys: 1,
        lua: COMMIT_COMPLETED_IF_OWNED_LUA,
      });
    }
  }

  async function releaseOwnedLock(redisKey: string, expectedPendingJson: string): Promise<void> {
    const promise =
      typeof cmdRedis.idempotencyReleaseLock === "function"
        ? cmdRedis.idempotencyReleaseLock(redisKey, expectedPendingJson)
        : options.redis.eval(RELEASE_LOCK_IF_OWNED_LUA, 1, redisKey, expectedPendingJson);
    await promise.catch(() => undefined);
  }

  return createMiddleware<AppBindings>(async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!MUTATING_METHODS.has(method)) {
      await next();
      return undefined;
    }

    const rawHeader = c.req.header("idempotency-key");
    if (rawHeader === undefined) {
      await next();
      return undefined;
    }

    const idempotencyKey = rawHeader.trim();
    if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      return jsonHttpError(c, 400, ERROR_CODES.VALIDATION_ERROR, "errors.idempotencyKeyInvalid");
    }

    const rawLength = c.req.header("content-length");
    if (rawLength) {
      const parsedLength = Number.parseInt(rawLength, 10);
      if (Number.isFinite(parsedLength) && parsedLength > maxRequestBytes) {
        return jsonHttpError(
          c,
          400,
          ERROR_CODES.VALIDATION_ERROR,
          "errors.idempotencyBodyTooLarge",
        );
      }
    }

    let clonedRequest: Request;
    try {
      clonedRequest = c.req.raw.clone();
    } catch {
      return jsonHttpError(
        c,
        400,
        ERROR_CODES.VALIDATION_ERROR,
        "errors.idempotencyBodyUnreadable",
      );
    }

    const hashedBody = await readBoundedBodyHash(clonedRequest, maxRequestBytes);
    if (!hashedBody.ok) {
      return jsonHttpError(
        c,
        400,
        ERROR_CODES.VALIDATION_ERROR,
        hashedBody.reason === "too_large"
          ? "errors.idempotencyBodyTooLarge"
          : "errors.idempotencyBodyUnreadable",
      );
    }

    const { bodyHash } = hashedBody;

    // Idempotency responses belong to the credential authorized to produce them.
    const apiKeyId = c.get("apiKeyId");
    const actorScope = apiKeyId ? `key:${apiKeyId}` : resolveActorScopeKey(c);
    const parsedUrl = URL.parse(c.req.url);
    const pathWithQuery = parsedUrl ? `${parsedUrl.pathname}${parsedUrl.search}` : c.req.path;
    const keyFingerprint = createHash("sha256")
      .update(`${actorScope}|${method}|${pathWithQuery}|${idempotencyKey}`)
      .digest("hex");
    const redisKey = `${REDIS_KEY_PREFIXES.idempotency}${keyFingerprint}`;

    const pendingRecord: PendingIdempotencyRecord = {
      state: "pending",
      lockToken: randomUUID(),
      bodyHash,
    };
    const pendingJson = JSON.stringify(pendingRecord);

    let acquired: "OK" | null;
    try {
      acquired = await options.redis.set(redisKey, pendingJson, "EX", pendingTtlSeconds, "NX");
    } catch (redisError) {
      logger.error(
        {
          scope: "[idempotency]",
          path: c.req.path,
          method,
          err: redisError,
        },
        "[idempotency] Failed to acquire Redis idempotency lock",
      );
      return jsonHttpError(
        c,
        503,
        ERROR_CODES.SERVICE_UNAVAILABLE,
        "errors.idempotencyUnavailable",
      );
    }

    if (acquired === null) {
      let existingRaw: string | null;
      try {
        existingRaw = await options.redis.get(redisKey);
      } catch (redisError) {
        logger.error(
          {
            scope: "[idempotency]",
            path: c.req.path,
            method,
            err: redisError,
          },
          "[idempotency] Failed to inspect existing Redis idempotency record",
        );
        return jsonHttpError(
          c,
          503,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          "errors.idempotencyUnavailable",
        );
      }

      const existing = existingRaw ? parseIdempotencyRecord(existingRaw) : null;

      if (!existing || existing.state === "pending") {
        c.header("Idempotency-In-Flight", "true");
        return jsonHttpError(c, 409, ERROR_CODES.CONFLICT, "errors.idempotencyInFlight");
      }

      if (existing.bodyHash !== bodyHash) {
        return jsonHttpError(c, 409, ERROR_CODES.CONFLICT, "errors.idempotencyConflict");
      }

      c.header("Idempotency-Replayed", "true");
      if (existing.cacheControl) {
        c.header("Cache-Control", existing.cacheControl);
      }
      const { locale } = getRequestPreferences(c);
      const isOriginalRepresentation = typeof existing.body === "string";
      c.header("Content-Language", isOriginalRepresentation ? existing.contentLanguage : locale);
      if (existing.status === 204 || existing.status === 205 || existing.status === 304) {
        return new Response(null, { status: existing.status, headers: c.res.headers });
      }
      c.header("Content-Type", existing.contentType);
      const body = typeof existing.body === "string" ? existing.body : existing.body[locale];
      return c.body(body, existing.status as ContentfulStatusCode);
    }

    try {
      await next();
    } catch (error) {
      await releaseOwnedLock(redisKey, pendingJson);
      throw error;
    }

    const status = c.res.status;
    // A throttled request has no committed result. Allow the same key after Retry-After.
    if (status === 429 || status >= 500) {
      await releaseOwnedLock(redisKey, pendingJson);
      return undefined;
    }

    const renderLocalizedError = c.get("renderLocalizedError");
    const rawContentType = c.res.headers.get("content-type") ?? "";
    const normalizedContentType = rawContentType.toLowerCase().split(";")[0]?.trim() ?? "";
    const isNoBodyStatus = status === 204 || status === 205 || status === 304;
    const isTextLikeContentType =
      normalizedContentType === "" ||
      (normalizedContentType.startsWith("text/") &&
        normalizedContentType !== "text/event-stream") ||
      normalizedContentType === "application/json" ||
      normalizedContentType.endsWith("+json") ||
      normalizedContentType === "application/xml" ||
      normalizedContentType.endsWith("+xml");

    const rawCacheControl = c.res.headers.get("cache-control");
    const isNoStore = (rawCacheControl ?? "")
      .toLowerCase()
      .split(",")
      .some((directive) => directive.trim() === "no-store");
    // A no-store download must be generated on demand. Replaying only the JSON body
    // would also lose its attachment disposition and skip the export audit.
    const isDownload = c.res.headers.get("content-disposition")?.startsWith("attachment");
    if ((isNoStore && isDownload) || (!isNoBodyStatus && !isTextLikeContentType)) {
      await releaseOwnedLock(redisKey, pendingJson);
      return undefined;
    }

    try {
      // Localize while the request's validation context is still in memory. Redis only
      // receives the public representations, and replay retains the original RequestId.
      // For `Cache-Control: no-store` responses (e.g. one-time secrets), persist a redacted
      // snapshot so same-key retries never duplicate writes and Redis never holds plaintext secrets.
      let responseBody: string | Record<(typeof SUPPORTED_LOCALES)[number], string>;
      if (renderLocalizedError) {
        responseBody = {
          "zh-CN": JSON.stringify(renderLocalizedError("zh-CN")),
          "en-US": JSON.stringify(renderLocalizedError("en-US")),
          "ja-JP": JSON.stringify(renderLocalizedError("ja-JP")),
        } satisfies Record<(typeof SUPPORTED_LOCALES)[number], string>;
      } else if (isNoBodyStatus) {
        responseBody = "";
      } else {
        const rawBody = await c.res.clone().text();
        if (isNoStore && rawBody.length > 0) {
          const isJson =
            normalizedContentType === "application/json" || normalizedContentType.endsWith("+json");
          if (isJson) {
            responseBody = JSON.stringify(redactSensitiveData(JSON.parse(rawBody)));
          } else {
            responseBody = redactSensitiveText(rawBody);
          }
        } else {
          responseBody = rawBody;
        }
      }
      const serializedBody =
        typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody);
      if (Buffer.byteLength(serializedBody, "utf8") > MAX_IDEMPOTENCY_RESPONSE_BYTES) {
        await releaseOwnedLock(redisKey, pendingJson);
        return undefined;
      }
      const contentType = rawContentType || "application/json; charset=UTF-8";
      const completedRecord: CompletedIdempotencyRecord = {
        state: "completed",
        bodyHash,
        status,
        contentType,
        contentLanguage: c.res.headers.get("content-language") ?? undefined,
        cacheControl: isNoStore ? (rawCacheControl ?? "no-store") : undefined,
        body: responseBody,
      };
      const completedJson = JSON.stringify(completedRecord);
      const ttlStr = String(completedTtlSeconds);
      if (typeof cmdRedis.idempotencyCommitCompleted === "function") {
        await cmdRedis.idempotencyCommitCompleted(redisKey, pendingJson, completedJson, ttlStr);
      } else {
        await options.redis.eval(
          COMMIT_COMPLETED_IF_OWNED_LUA,
          1,
          redisKey,
          pendingJson,
          completedJson,
          ttlStr,
        );
      }
    } catch (cacheError) {
      logger.error(
        {
          scope: "[idempotency]",
          path: c.req.path,
          method,
          err: cacheError,
        },
        "[idempotency] Failed to store completed response snapshot",
      );
      await releaseOwnedLock(redisKey, pendingJson);
    }

    return undefined;
  });
}
