import { isSensitiveKey, REDACTED_VALUE, redactSensitiveData } from "@workspace/shared";

import type { ErrorMessageKey } from "./errors";

/**
 * Canonical Redis key prefixes shared across API services, security middlewares,
 * Better Auth secondary storage, and the Cache Monitor registry.
 *
 * Adding a new Redis namespace here automatically governs its prefix, display masking,
 * opaque-handle enforcement, and value redaction policy in one place.
 */
export const REDIS_KEY_PREFIXES = {
  auth: "ba:",
  authz: "authz:user:",
  dict: "dict:type:",
  config: "config:key:",
  rateLimit: "rl:",
  idempotency: "idemp:",
  bull: "bull:",
} as const;

// Revocation markers are part of the read-only, opaque Better Auth namespace.
export const AUTH_REVOKED_SESSION_PREFIX = `${REDIS_KEY_PREFIXES.auth}revoked-session:`;

export const REDIS_NAMESPACE_IDS = [
  "auth",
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
  readonly label: string;
  readonly prefix: string;
  readonly description: string;
  readonly sensitive: boolean;
  /** When true, Cache Monitor allows inspection only and blocks single-key or prefix UNLINK deletes. */
  readonly readOnly: boolean;
  /** When true, raw Redis keys must never cross HTTP boundaries; callers must use encrypted `ref:` handles. */
  readonly requireOpaqueHandle: boolean;
  readonly opaqueHandleErrorKey?: ErrorMessageKey;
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

function formatAuthDisplayKey(rawKey: string): string {
  const prefix = REDIS_KEY_PREFIXES.auth;
  const suffix = rawKey.slice(prefix.length);
  if (suffix.startsWith("active-sessions-") || suffix.startsWith("rate-limit")) {
    return rawKey;
  }
  if (suffix.length <= 8) {
    return `${prefix}****`;
  }
  return `${prefix}${suffix.slice(0, 4)}****${suffix.slice(-4)}`;
}

function redactAuthPreview(rawValue: string): RedactPreviewResult {
  const parsed = tryParseJson(rawValue);
  if (!parsed.ok) {
    return { preview: REDACTED_VALUE, redacted: true };
  }
  const val = parsed.value;
  if (
    val === null ||
    typeof val !== "object" ||
    (Array.isArray(val) && val.some((entry) => typeof entry !== "object" || entry === null))
  ) {
    return { preview: REDACTED_VALUE, redacted: true };
  }
  return {
    preview: JSON.stringify(redactSensitiveData(val), null, 2),
    redacted: true,
  };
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
    label: "权限快照",
    prefix: REDIS_KEY_PREFIXES.authz,
    description: "用户 RBAC 权限码与五级 Data Scope 快照缓存",
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "dict",
    label: "数据字典",
    prefix: REDIS_KEY_PREFIXES.dict,
    description: "启用状态的字典项按字典编码缓存",
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "config",
    label: "系统参数",
    prefix: REDIS_KEY_PREFIXES.config,
    description: "运行期全局系统参数缓存（敏感键自动脱敏）",
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: redactConfigPreview,
  },
  {
    id: "rateLimit",
    label: "接口限流",
    prefix: REDIS_KEY_PREFIXES.rateLimit,
    description: "API 分级限流固定窗口计数器",
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "idempotency",
    label: "幂等防重",
    prefix: REDIS_KEY_PREFIXES.idempotency,
    description: "写接口 Idempotency-Key 锁与响应快照（敏感字段自动脱敏）",
    sensitive: true,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: redactIdempotencyPreview,
  },
  {
    id: "auth",
    label: "认证会话",
    prefix: REDIS_KEY_PREFIXES.auth,
    description: "Better Auth Session 二级存储（敏感，键名与值均强制脱敏）",
    sensitive: true,
    readOnly: false,
    requireOpaqueHandle: true,
    opaqueHandleErrorKey: "errors.sessionCacheOpaqueHandleRequired",
    formatDisplayKey: formatAuthDisplayKey,
    redactPreview: redactAuthPreview,
  },
  {
    id: "bull",
    label: "作业调度队列",
    prefix: REDIS_KEY_PREFIXES.bull,
    description: "BullMQ 定时任务与异步作业队列元数据（只读受保护，禁止经缓存监控清理）",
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
