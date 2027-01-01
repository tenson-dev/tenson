import { REDACTED_VALUE, type RedactOptions, redactSensitiveData } from "@tenson/shared";
import { isSensitiveConfigKey } from "@tenson/shared/settings";

export const CONFIG_PUBLIC_SETTINGS_CACHE_ID = "!public-settings";

/**
 * Canonical Redis key prefixes shared across API services, security middleware,
 * and the Cache Monitor registry.
 *
 * Adding a new Redis namespace here automatically governs its prefix, display masking,
 * opaque-handle enforcement, and value redaction policy in one place.
 */
export const REDIS_KEY_PREFIXES = {
  authz: "{authz}:user:",
  dict: "{dict}:type:",
  config: "{config}:key:",
  rateLimit: "{rl}:",
  metering: "{metering}:",
  agent: "{agent}:",
  notificationCooldown: "{notification}:cooldown:",
  idempotency: "{idemp}:",
  bull: "{bull}:",
  storageInspection: "{monitor}:storage-inspect:",
  jobLock: "{joblock}:",
  sseReplay: "{sse}:replay:",
  serverNodes: "{monitor}:node:",
  ssoState: "{sso}:state:",
  mcpOAuthState: "{mcp-oauth}:state:",
} as const;

// The tag fixes the slot even when an ID contains braces. Generation hashes must survive data scans.
export const REDIS_CACHE_NAMESPACES = {
  authz: { prefix: REDIS_KEY_PREFIXES.authz, generationKey: "{authz}:generation" },
  dict: { prefix: REDIS_KEY_PREFIXES.dict, generationKey: "{dict}:generation" },
  config: { prefix: REDIS_KEY_PREFIXES.config, generationKey: "{config}:generation" },
} as const;

export const REDIS_NAMESPACE_IDS = [
  "authz",
  "dict",
  "config",
  "rateLimit",
  "metering",
  "agent",
  "notificationCooldown",
  "idempotency",
  "bull",
  "storageInspection",
  "jobLock",
  "sseReplay",
  "serverNodes",
  "ssoState",
  "mcpOAuthState",
] as const;

export type RedisNamespaceId = (typeof REDIS_NAMESPACE_IDS)[number];

export interface RedactPreviewResult {
  preview: string;
  redacted: boolean;
}

export interface RedisNamespaceSpec {
  readonly id: RedisNamespaceId;
  readonly prefix: string;
  readonly generationKey?: string;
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
  return redactJsonPreview(rawValue);
}

function redactJsonPreview(rawValue: string, options?: RedactOptions): RedactPreviewResult {
  const parsed = tryParseJson(rawValue);
  if (parsed.ok) {
    const rendered = JSON.stringify(redactSensitiveData(parsed.value, options), null, 2);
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
  // A versioned cache envelope or a corrupt payload can both contain the underlying value.
  if (isSensitiveConfigKey(configKeyName)) {
    return { preview: REDACTED_VALUE, redacted: true };
  }
  return redactJsonPreview(rawValue, { isSensitiveKey: isSensitiveConfigKey });
}

export const REDIS_NAMESPACES: readonly RedisNamespaceSpec[] = [
  {
    id: "authz",
    ...REDIS_CACHE_NAMESPACES.authz,
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "dict",
    ...REDIS_CACHE_NAMESPACES.dict,
    sensitive: false,
    readOnly: false,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "config",
    ...REDIS_CACHE_NAMESPACES.config,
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
  {
    id: "storageInspection",
    prefix: REDIS_KEY_PREFIXES.storageInspection,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: true,
    formatDisplayKey: identityDisplayKey,
    redactPreview: () => ({ preview: REDACTED_VALUE, redacted: true }),
  },
  {
    id: "jobLock",
    prefix: REDIS_KEY_PREFIXES.jobLock,
    sensitive: false,
    readOnly: true,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "metering",
    prefix: REDIS_KEY_PREFIXES.metering,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: true,
    formatDisplayKey: () => REDACTED_VALUE,
    redactPreview: () => ({ preview: REDACTED_VALUE, redacted: true }),
  },
  {
    id: "agent",
    prefix: REDIS_KEY_PREFIXES.agent,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: true,
    formatDisplayKey: () => REDACTED_VALUE,
    redactPreview: () => ({ preview: REDACTED_VALUE, redacted: true }),
  },
  {
    id: "notificationCooldown",
    prefix: REDIS_KEY_PREFIXES.notificationCooldown,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: true,
    formatDisplayKey: () => REDACTED_VALUE,
    redactPreview: () => ({ preview: REDACTED_VALUE, redacted: true }),
  },
  {
    id: "ssoState",
    prefix: REDIS_KEY_PREFIXES.ssoState,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: true,
    formatDisplayKey: () => REDACTED_VALUE,
    redactPreview: () => ({ preview: REDACTED_VALUE, redacted: true }),
  },
  {
    id: "mcpOAuthState",
    prefix: REDIS_KEY_PREFIXES.mcpOAuthState,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: true,
    formatDisplayKey: () => REDACTED_VALUE,
    redactPreview: () => ({ preview: REDACTED_VALUE, redacted: true }),
  },
  {
    id: "sseReplay",
    prefix: REDIS_KEY_PREFIXES.sseReplay,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: false,
    formatDisplayKey: identityDisplayKey,
    redactPreview: defaultRedactPreview,
  },
  {
    id: "serverNodes",
    prefix: REDIS_KEY_PREFIXES.serverNodes,
    sensitive: true,
    readOnly: true,
    requireOpaqueHandle: true,
    formatDisplayKey: identityDisplayKey,
    redactPreview: () => ({ preview: REDACTED_VALUE, redacted: true }),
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
