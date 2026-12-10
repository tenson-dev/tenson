import { isSensitiveKey, REDACTED_VALUE, redactSensitiveData } from "@workspace/shared";

/**
 * Canonical Redis key prefixes shared across API services, security middleware,
 * and the Cache Monitor registry.
 *
 * Adding a new Redis namespace here automatically governs its prefix, display masking,
 * opaque-handle enforcement, and value redaction policy in one place.
 */
export const REDIS_KEY_PREFIXES = {
  authz: "authz:user:",
  dict: "dict:type:",
  config: "config:key:",
  rateLimit: "rl:",
  idempotency: "idemp:",
  bull: "bull:",
} as const;

export const REDIS_NAMESPACE_IDS = [
  "authz",
  "dict",
  "config",
  "rateLimit",
  "idempotency",
  "bull",
] as const;

export type RedisNamespaceId = (typeof REDIS_NAMESPACE_IDS)[number];

export interface RedactPreviewResult {
  preview: string;
  redacted: boolean;
}

export interface RedisNamespaceSpec {
  readonly id: RedisNamespaceId;
  readonly prefix: string;
  readonly sensitive: boolean;
  /** When true, Cache Monitor allows inspection only and blocks single-key or prefix UNLINK deletes. */
  readonly readOnly: boolean;
  /** When true, raw Redis keys must never cross HTTP boundaries; callers must use encrypted `ref:` handles. */
  readonly requireOpaqueHandle: boolean;
  /** Formats a raw Redis key for safe UI / Audit Log display. */
  readonly formatDisplayKey: (rawKey: string) => string;
  /** Redacts a raw Redis value preview according to the namespace's security posture. */
  readonly redactPreview: (rawValue: string, rawKey: string) => RedactPreviewResult;
}

function tryParseJson(rawValue: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(rawValue) };
  } catch {
    return { ok: false };
  }
}

function identityDisplayKey(rawKey: string): string {
  return rawKey;
}

function defaultRedactPreview(rawValue: string): RedactPreviewResult {
  const parsed = tryParseJson(rawValue);
  if (parsed.ok) {
    const rendered = JSON.stringify(redactSensitiveData(parsed.value), null, 2);
    return { preview: rendered, redacted: rendered.includes(REDACTED_VALUE) };
  }
  return { preview: rawValue, redacted: false };
}

function redactIdempotencyPreview(rawValue: string): RedactPreviewResult {
  const parsed = tryParseJson(rawValue);
  if (!parsed.ok) {
    return { preview: REDACTED_VALUE, redacted: true };
  }
  const candidate = parsed.value;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    const copy = { ...(candidate as Record<string, unknown>) };
    if (typeof copy.body === "string") {
      try {
        copy.body = redactSensitiveData(JSON.parse(copy.body));
      } catch {
        copy.body = REDACTED_VALUE;
      }
    }
    return {
      preview: JSON.stringify(redactSensitiveData(copy), null, 2),
      redacted: true,
    };
  }
  return {
    preview: JSON.stringify(redactSensitiveData(candidate), null, 2),
    redacted: true,
  };
}

function redactConfigPreview(rawValue: string, rawKey: string): RedactPreviewResult {
  const configKeyName = rawKey.slice(REDIS_KEY_PREFIXES.config.length);
  const keyIsSensitive = isSensitiveKey(configKeyName);
  const parsed = tryParseJson(rawValue);
  if (parsed.ok) {
    if (
      keyIsSensitive &&
      (parsed.value === null || typeof parsed.value !== "object" || Array.isArray(parsed.value))
    ) {
      return { preview: REDACTED_VALUE, redacted: true };
    }
    const redactedObj = redactSensitiveData(parsed.value);
    if (
      keyIsSensitive &&
      redactedObj &&
      typeof redactedObj === "object" &&
      !Array.isArray(redactedObj)
    ) {
      (redactedObj as Record<string, unknown>).configValue = REDACTED_VALUE;
    }
    const rendered = JSON.stringify(redactedObj, null, 2);
    return {
      preview: rendered,
      redacted: keyIsSensitive || rendered.includes(REDACTED_VALUE),
    };
  }
  return keyIsSensitive
    ? { preview: REDACTED_VALUE, redacted: true }
    : { preview: rawValue, redacted: false };
}

export const REDIS_NAMESPACES: readonly RedisNamespaceSpec[] = [
  {
    id: "authz",
    prefix: REDIS_KEY_PREFIXES.authz,
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "dict",
    prefix: REDIS_KEY_PREFIXES.dict,
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "config",
    prefix: REDIS_KEY_PREFIXES.config,
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: redactConfigPreview,
  },
  {
    id: "rateLimit",
    prefix: REDIS_KEY_PREFIXES.rateLimit,
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "idempotency",
    prefix: REDIS_KEY_PREFIXES.idempotency,
    sensitive: true,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: redactIdempotencyPreview,
  },
  {
    id: "bull",
    prefix: REDIS_KEY_PREFIXES.bull,
    sensitive: false,
    readOnly: true,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
] as const;

const NAMESPACE_BY_ID = new Map<RedisNamespaceId, RedisNamespaceSpec>(
  REDIS_NAMESPACES.map((spec) => [spec.id, spec]),
);

export function getRedisNamespace(id: RedisNamespaceId): RedisNamespaceSpec | undefined {
  return NAMESPACE_BY_ID.get(id);
}

export function resolveRedisNamespaceForRawKey(rawKey: string): RedisNamespaceSpec | null {
  for (const spec of REDIS_NAMESPACES) {
    if (rawKey.startsWith(spec.prefix) && rawKey.length > spec.prefix.length) {
      return spec;
    }
  }
  return null;
}

export function formatDisplayCacheKey(rawKey: string, namespace: RedisNamespaceSpec): string {
  return namespace.formatDisplayKey(rawKey);
}
