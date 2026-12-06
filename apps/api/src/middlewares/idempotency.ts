import { createHash } from "node:crypto";

import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "@workspace/auth/server";
import { ERROR_CODES } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Redis } from "ioredis";

import type { AppBindings } from "../lib/openapi";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,128}$/;

interface PendingIdempotencyRecord {
  state: "pending";
  bodyHash: string;
}

interface CompletedIdempotencyRecord {
  state: "completed";
  bodyHash: string;
  status: number;
  contentType: string;
  body: string;
}

type IdempotencyRecord = PendingIdempotencyRecord | CompletedIdempotencyRecord;

export interface CreateIdempotencyMiddlewareOptions {
  redis: Redis;
  trustedProxies?: string[];
  pendingTtlSeconds?: number;
  completedTtlSeconds?: number;
}

function hashBodyBytes(buffer: ArrayBuffer): string {
  return createHash("sha256").update(Buffer.from(buffer)).digest("hex");
}

function parseIdempotencyRecord(raw: string): IdempotencyRecord | null {
  try {
    const parsed = JSON.parse(raw) as Partial<IdempotencyRecord>;
    if (parsed.state === "pending" && typeof parsed.bodyHash === "string") {
      return { state: "pending", bodyHash: parsed.bodyHash };
    }
    if (
      parsed.state === "completed" &&
      typeof parsed.bodyHash === "string" &&
      typeof parsed.status === "number" &&
      typeof parsed.contentType === "string" &&
      typeof parsed.body === "string"
    ) {
      return {
        state: "completed",
        bodyHash: parsed.bodyHash,
        status: parsed.status,
        contentType: parsed.contentType,
        body: parsed.body,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function createIdempotencyMiddleware(
  options: CreateIdempotencyMiddlewareOptions,
): MiddlewareHandler<AppBindings> {
  const trustedProxies = options.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const pendingTtlSeconds = Math.max(5, options.pendingTtlSeconds ?? 30);
  const completedTtlSeconds = Math.max(10, options.completedTtlSeconds ?? 300);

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
      return c.json(
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Idempotency-Key 请求头格式无效（须为 1-128 位可见 ASCII 字符）",
          requestId: c.get("requestId"),
        },
        400,
      );
    }

    const bodyBuffer = await c.req.raw
      .clone()
      .arrayBuffer()
      .catch(() => new ArrayBuffer(0));
    const bodyHash = hashBodyBytes(bodyBuffer);

    const auth = c.get("auth");
    const ip = extractClientIp(c.req.raw.headers, trustedProxies) ?? "unknown";
    const actorScope = auth?.userId ? `u:${auth.userId}` : `ip:${ip}`;
    const keyFingerprint = createHash("sha256")
      .update(`${actorScope}|${method}|${c.req.path}|${idempotencyKey}`)
      .digest("hex");
    const redisKey = `idemp:${keyFingerprint}`;

    const pendingRecord: PendingIdempotencyRecord = { state: "pending", bodyHash };
    const acquired = await options.redis.set(
      redisKey,
      JSON.stringify(pendingRecord),
      "EX",
      pendingTtlSeconds,
      "NX",
    );

    if (acquired === null) {
      const existingRaw = await options.redis.get(redisKey);
      const existing = existingRaw ? parseIdempotencyRecord(existingRaw) : null;

      if (!existing || existing.state === "pending") {
        return c.json(
          {
            code: ERROR_CODES.CONFLICT,
            message: "相同请求正在处理中，请勿重复提交",
            requestId: c.get("requestId"),
          },
          409,
        );
      }

      if (existing.bodyHash !== bodyHash) {
        return c.json(
          {
            code: ERROR_CODES.CONFLICT,
            message: "Idempotency-Key 已被用于不同的请求参数，请重新发起提交",
            requestId: c.get("requestId"),
          },
          409,
        );
      }

      c.header("Idempotency-Replayed", "true");
      c.header("Content-Type", existing.contentType);
      return c.body(existing.body, existing.status as ContentfulStatusCode);
    }

    try {
      await next();
    } catch (error) {
      await options.redis.del(redisKey).catch(() => undefined);
      throw error;
    }

    const status = c.res.status;
    if (status >= 500) {
      await options.redis.del(redisKey).catch(() => undefined);
      return undefined;
    }

    try {
      const responseBody = await c.res.clone().text();
      const contentType = c.res.headers.get("content-type") ?? "application/json; charset=UTF-8";
      const completedRecord: CompletedIdempotencyRecord = {
        state: "completed",
        bodyHash,
        status,
        contentType,
        body: responseBody,
      };
      await options.redis.set(redisKey, JSON.stringify(completedRecord), "EX", completedTtlSeconds);
    } catch (cacheError) {
      console.error("[idempotency] Failed to store completed response snapshot", {
        path: c.req.path,
        method,
        error: cacheError instanceof Error ? cacheError.message : String(cacheError),
      });
      await options.redis.del(redisKey).catch(() => undefined);
    }

    return undefined;
  });
}
