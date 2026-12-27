import {
  type CreateDbPoolConfig,
  createFieldCryptoKeyRing,
  DEFAULT_BLIND_INDEX_BITS,
  DEFAULT_DB_CONNECTION_TIMEOUT_MS,
  DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  DEFAULT_DB_IDLE_TIMEOUT_MS,
  DEFAULT_DB_LOCK_TIMEOUT_MS,
  DEFAULT_DB_POOL_MAX,
  DEFAULT_DB_STATEMENT_TIMEOUT_MS,
  type FieldCryptoKeyRing,
  MAX_BLIND_INDEX_BITS,
  MIN_BLIND_INDEX_BITS,
  parseDbSslEnv,
  parseLegacyEncryptionKeys,
  resolveDbConnectionTls,
} from "@tenson/db";
import { DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES, USER_PASSWORD_MAX_LENGTH } from "@tenson/shared";
import { z } from "zod";

import { findInvalidTrustedProxyCidrs } from "./lib/http/client-ip";
import { agentObserverEnvFields, observabilityEnvFields } from "./lib/infra/observability/config";
import { loadWorkspaceEnvFile } from "./lib/infra/observability/env-file";
import { isValidAllowedHostEntry } from "./lib/infra/ssrf";
import type { CaptchaConfig } from "./middlewares/captcha";
import { DEFAULT_OLLAMA_BASE_URL } from "./modules/agent/models/providers/catalog";
import type { PublicCaptchaConfig } from "./modules/auth-config/route";
import { oidcProvidersSchema } from "./modules/sso/providers";
import type { ObjectStorageConfig } from "./modules/storage/transport/s3";
import { usernameFieldSchema } from "./modules/users/schema";

export { loadWorkspaceEnvFile };

const DEV_PLACEHOLDER_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const DEV_PLACEHOLDER_AUTH_SECRET = "replace_with_at_least_32_chars_random_secret_dev_only";
const HEX_64_PATTERN = /^[0-9a-fA-F]{64}$/;

function emptyStringToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

function createBooleanStringSchema(defaultValue: boolean) {
  return z.preprocess(
    emptyStringToUndefined,
    z.union([z.boolean(), z.stringbool()]).default(defaultValue),
  );
}

function splitCommaSeparated(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function allowedHostsSchema(variable: string) {
  return z
    .string()
    .default("")
    .transform(splitCommaSeparated)
    .superRefine((entries, ctx) => {
      const invalid = entries.filter((entry) => !isValidAllowedHostEntry(entry));
      if (invalid.length > 0) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid ${variable} entries: ${invalid.join(", ")}`,
        });
      }
    });
}

const httpUrlSchema = z.url({ protocol: /^https?$/ });
const httpOriginSchema = httpUrlSchema
  .transform((value) => new URL(value))
  .refine(
    (url) => url.href === `${url.origin}/` && !url.hostname.includes("*"),
    "Expected an explicit HTTP(S) origin without credentials, path, query or fragment",
  )
  .transform((url) => url.origin);

const booleanTrueDefaultSchema = createBooleanStringSchema(true);
const booleanFalseDefaultSchema = createBooleanStringSchema(false);

function parseEnv<T>(
  schema: z.ZodType<T>,
  raw: Record<string, string | undefined>,
  profile: string,
): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new Error(
      `Invalid ${profile} environment configuration:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}

function optionalIntField(min: number, max?: number) {
  let schema = z.coerce.number().int().min(min);
  if (max !== undefined) schema = schema.max(max);
  return z.preprocess(emptyStringToUndefined, schema.optional());
}

const databaseEnvFields = {
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url(),
  DB_POOL_MAX: optionalIntField(1, 200),
  DB_WORKER_POOL_MAX: optionalIntField(1, 200),
  DB_POOL_MIN: optionalIntField(0, 100),
  DB_IDLE_TIMEOUT_MS: optionalIntField(0, 3_600_000),
  DB_CONNECTION_TIMEOUT_MS: optionalIntField(100, 120_000),
  DB_STATEMENT_TIMEOUT_MS: optionalIntField(0, 3_600_000),
  DB_LOCK_TIMEOUT_MS: optionalIntField(0, 600_000),
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: optionalIntField(0, 3_600_000),
  DB_SSL_MODE: z.string().optional(),
  DB_SSL_CA: z.string().optional(),
  DB_SSL_REJECT_UNAUTHORIZED: z.string().optional(),
  ENABLE_DEMO_MODULES: booleanFalseDefaultSchema,
};
const baseEnvFields = {
  ...databaseEnvFields,
  REDIS_URL: z.url(),
};

const mailEnvFields = {
  MAIL_PROVIDER: z.preprocess(
    emptyStringToUndefined,
    z.enum(["none", "resend", "smtp"]).default("none"),
  ),
  MAIL_FROM: z.string().trim().optional().default(""),
  RESEND_API_KEY: z.string().trim().optional().default(""),
  SMTP_HOST: z.string().trim().optional().default(""),
  SMTP_PORT: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(65535).default(587),
  ),
  SMTP_SECURE: booleanFalseDefaultSchema,
  SMTP_USER: z.string().trim().optional().default(""),
  SMTP_PASS: z.string().optional().default(""),
  JOB_ALERT_EMAIL_TO: z.string().trim().optional().default(""),
};

const authCoreEnvFields = {
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  APP_URL: httpUrlSchema.default("http://localhost:3000"),
};

const apiHttpEnvFields = {
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform(splitCommaSeparated)
    .pipe(z.array(httpOriginSchema)),
  TRUSTED_ORIGINS: z
    .string()
    .default("")
    .transform(splitCommaSeparated)
    .pipe(z.array(httpUrlSchema)),
  API_HOST: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).default("0.0.0.0")),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HTTP_HEADERS_TIMEOUT_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1_000).max(600_000).default(60_000),
  ),
  HTTP_KEEP_ALIVE_TIMEOUT_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1_000).max(600_000).default(65_000),
  ),
  HTTP_REQUEST_TIMEOUT_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(0).max(3_600_000).default(120_000),
  ),
  CAPTCHA_PROVIDER: z.enum(["none", "turnstile", "altcha"]).default("turnstile"),
  TURNSTILE_SECRET_KEY: z.string().optional().default(""),
  TURNSTILE_SITE_KEY: z.string().optional().default(""),
  ALTCHA_HMAC_KEY: z.string().optional().default(""),
  TRUSTED_PROXIES: z.string().optional().default(""),
  OPENAPI_PUBLIC: booleanFalseDefaultSchema,
  METRICS_TOKEN: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .min(32)
      .regex(/^[\x21-\x7e]+$/u)
      .optional(),
  ),
  SYNC_EXPORT_MAX_ROWS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).default(5_000),
  ),
  ASYNC_IMPORT_THRESHOLD_BYTES: z.preprocess(
    emptyStringToUndefined,
    z.coerce
      .number()
      .int()
      .min(1)
      .max(DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES)
      .default(128 * 1024),
  ),
  ENABLE_EMBEDDED_WORKERS: booleanTrueDefaultSchema,
  SSE_MAX_CONNECTIONS_PER_USER: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(1_000).default(5),
  ),
  SSE_MAX_GLOBAL_CONNECTIONS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(100_000).default(1_000),
  ),
};

const keyVersionPattern = /^v[1-9]\d*$/;
const secondaryBlindIndexSchema = z
  .string()
  .trim()
  .regex(/^v[1-9]\d*:\d{1,2}:[0-9a-fA-F]{64}$/, "Expected v<N>:<bits>:<64-hex>")
  .transform((value) => {
    const [version, bits, keyHex] = value.split(":") as [string, string, string];
    return { version, bits: Number(bits), keyHex };
  })
  .refine(({ bits }) => bits >= MIN_BLIND_INDEX_BITS && bits <= MAX_BLIND_INDEX_BITS, {
    error: `Blind index width must be from ${MIN_BLIND_INDEX_BITS} to ${MAX_BLIND_INDEX_BITS} bits`,
  });

const cryptoEnvFields = {
  FIELD_ENCRYPTION_KEY: z
    .string()
    .regex(HEX_64_PATTERN, "FIELD_ENCRYPTION_KEY must be a 64-character hex string"),
  FIELD_ENCRYPTION_KEY_VERSION: z
    .string()
    .regex(keyVersionPattern, "FIELD_ENCRYPTION_KEY_VERSION must match v<N> (e.g. v1)")
    .default("v1"),
  FIELD_ENCRYPTION_LEGACY_KEYS: z.string().optional().default(""),
  BLIND_INDEX_KEY: z
    .string()
    .refine(
      (value) => value.trim().length === 0 || HEX_64_PATTERN.test(value.trim()),
      "BLIND_INDEX_KEY must be empty or a 64-character hex string",
    )
    .optional()
    .default(""),
  BLIND_INDEX_KEY_VERSION: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .regex(keyVersionPattern, "BLIND_INDEX_KEY_VERSION must match v<N> (e.g. v1)")
      .default("v1"),
  ),
  BLIND_INDEX_BITS: z.preprocess(
    emptyStringToUndefined,
    z.coerce
      .number()
      .int()
      .min(MIN_BLIND_INDEX_BITS)
      .max(MAX_BLIND_INDEX_BITS)
      .default(DEFAULT_BLIND_INDEX_BITS),
  ),
  BLIND_INDEX_SECONDARY_KEY: z.preprocess(
    emptyStringToUndefined,
    secondaryBlindIndexSchema.optional(),
  ),
};

const scanEnvFields = {
  CLAMAV_HOST: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).optional()),
  CLAMAV_PORT: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(65535).default(3310),
  ),
};

const storageEnvFields = {
  S3_ENDPOINT: z.url(),
  S3_PUBLIC_ENDPOINT: z.preprocess(emptyStringToUndefined, httpUrlSchema.optional()),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: booleanTrueDefaultSchema,
};

export const DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD = "Aa123456!";

const seedEnvFields = {
  SEED_SUPER_ADMIN_USERNAME: z.preprocess(
    emptyStringToUndefined,
    usernameFieldSchema.transform((username) => username.toLowerCase()).default("admin"),
  ),
  SEED_SUPER_ADMIN_EMAIL: z.preprocess(
    emptyStringToUndefined,
    z.email().default("admin@example.com"),
  ),
  SEED_SUPER_ADMIN_PASSWORD: z.string().trim().max(USER_PASSWORD_MAX_LENGTH).default(""),
  SEED_SUPER_ADMIN_NAME: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default("超级管理员"),
  ),
};

function resolveCaptcha(
  data: Pick<
    ApiEnv,
    "CAPTCHA_PROVIDER" | "TURNSTILE_SECRET_KEY" | "TURNSTILE_SITE_KEY" | "ALTCHA_HMAC_KEY"
  >,
): ApiEnv["captcha"] {
  if (data.CAPTCHA_PROVIDER === "altcha") {
    return {
      server: { provider: "altcha", hmacKey: data.ALTCHA_HMAC_KEY.trim() },
      publicConfig: { provider: "altcha", siteKey: null },
    };
  }
  const secretKey = data.TURNSTILE_SECRET_KEY.trim();
  if (data.CAPTCHA_PROVIDER === "none" || !secretKey) {
    return { server: null, publicConfig: { provider: "none", siteKey: null } };
  }
  const siteKey = data.TURNSTILE_SITE_KEY.trim();
  return {
    server: { provider: "cloudflare-turnstile", secretKey },
    publicConfig: { provider: "cloudflare-turnstile", siteKey },
  };
}

type CryptoEnv = Pick<ApiEnv, keyof typeof cryptoEnvFields>;
type StorageEnv = Pick<ApiEnv, keyof typeof storageEnvFields>;

// Worker can start without object storage or field encryption. Empty environment
// entries count as absent here, while API requires the configured values.
function optionalWorkerField<T extends z.ZodType>(schema: T) {
  return z.preprocess(emptyStringToUndefined, schema.optional());
}

const optionalWorkerCryptoEnvFields = {
  ...cryptoEnvFields,
  FIELD_ENCRYPTION_KEY: optionalWorkerField(cryptoEnvFields.FIELD_ENCRYPTION_KEY),
  FIELD_ENCRYPTION_KEY_VERSION: z.preprocess(
    emptyStringToUndefined,
    cryptoEnvFields.FIELD_ENCRYPTION_KEY_VERSION,
  ),
};

const workerStorageConnection = z.object({
  S3_ENDPOINT: optionalWorkerField(storageEnvFields.S3_ENDPOINT),
  S3_REGION: optionalWorkerField(storageEnvFields.S3_REGION),
  S3_BUCKET: optionalWorkerField(storageEnvFields.S3_BUCKET),
  S3_ACCESS_KEY: optionalWorkerField(storageEnvFields.S3_ACCESS_KEY),
  S3_SECRET_KEY: optionalWorkerField(storageEnvFields.S3_SECRET_KEY),
});

const storageKeys = workerStorageConnection.keyof().options;

type RawWorkerEnv = z.infer<typeof workerEnvSchema>;

function hasWorkerStorage(data: RawWorkerEnv): data is RawWorkerEnv & StorageEnv {
  return storageKeys.every((key) => !!data[key]);
}

function hasWorkerCrypto(data: RawWorkerEnv): data is RawWorkerEnv & CryptoEnv {
  return !!data.FIELD_ENCRYPTION_KEY;
}

function validateFieldCryptoConfig(
  data: CryptoEnv & Pick<ApiEnv, "NODE_ENV">,
  ctx: z.RefinementCtx,
): void {
  let parsedLegacyKeys: Record<string, string> = {};
  if (data.FIELD_ENCRYPTION_LEGACY_KEYS.trim().length > 0) {
    try {
      parsedLegacyKeys = parseLegacyEncryptionKeys(data.FIELD_ENCRYPTION_LEGACY_KEYS);
      if (data.FIELD_ENCRYPTION_KEY_VERSION in parsedLegacyKeys) {
        ctx.addIssue({
          code: "custom",
          path: ["FIELD_ENCRYPTION_LEGACY_KEYS"],
          message: `Legacy keys must not redeclare active FIELD_ENCRYPTION_KEY_VERSION (${data.FIELD_ENCRYPTION_KEY_VERSION})`,
        });
      }
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        path: ["FIELD_ENCRYPTION_LEGACY_KEYS"],
        message: error instanceof Error ? error.message : "Invalid FIELD_ENCRYPTION_LEGACY_KEYS",
      });
    }
  }

  const secondary = data.BLIND_INDEX_SECONDARY_KEY;
  if (secondary?.version === data.BLIND_INDEX_KEY_VERSION) {
    ctx.addIssue({
      code: "custom",
      path: ["BLIND_INDEX_SECONDARY_KEY"],
      message:
        "Secondary blind index key must have a different version from BLIND_INDEX_KEY_VERSION",
    });
  }
  const hasKeyRotation =
    data.FIELD_ENCRYPTION_KEY_VERSION !== "v1" ||
    Object.keys(parsedLegacyKeys).length > 0 ||
    data.BLIND_INDEX_KEY_VERSION !== "v1" ||
    secondary !== undefined;
  if (hasKeyRotation && data.BLIND_INDEX_KEY.trim().length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["BLIND_INDEX_KEY"],
      message:
        "BLIND_INDEX_KEY is required during key rotation so existing blind index lookups remain valid",
    });
  }

  if (data.NODE_ENV === "production") {
    if (data.FIELD_ENCRYPTION_KEY.toLowerCase() === DEV_PLACEHOLDER_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["FIELD_ENCRYPTION_KEY"],
        message: "FIELD_ENCRYPTION_KEY must not use the example placeholder in production",
      });
    }
    if (
      Object.values(parsedLegacyKeys).some(
        (keyHex) => keyHex.toLowerCase() === DEV_PLACEHOLDER_ENCRYPTION_KEY,
      )
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["FIELD_ENCRYPTION_LEGACY_KEYS"],
        message: "FIELD_ENCRYPTION_LEGACY_KEYS must not use the example placeholder in production",
      });
    }
    if (data.BLIND_INDEX_KEY.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["BLIND_INDEX_KEY"],
        message:
          "BLIND_INDEX_KEY is required in production to keep blind indexes decoupled from key rotation",
      });
    } else if (data.BLIND_INDEX_KEY.trim().toLowerCase() === DEV_PLACEHOLDER_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["BLIND_INDEX_KEY"],
        message: "BLIND_INDEX_KEY must not use the example placeholder in production",
      });
    }
    if (secondary?.keyHex.toLowerCase() === DEV_PLACEHOLDER_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["BLIND_INDEX_SECONDARY_KEY"],
        message: "BLIND_INDEX_SECONDARY_KEY must not use the example placeholder in production",
      });
    }
  }
}

const agentEnvFields = {
  KNOWLEDGE_FTS: z
    .union([
      z.enum(["builtin", "pg_bigm", "pgroonga"]).transform((engine) => ({ engine })),
      z
        .string()
        .startsWith("regconfig:")
        .transform((value) => value.slice("regconfig:".length).trim())
        .pipe(z.string().min(1))
        .transform((config) => ({ engine: "regconfig" as const, config })),
    ])
    .prefault("builtin"),
  KNOWLEDGE_PARSER_PROVIDER: z.preprocess(
    emptyStringToUndefined,
    z.enum(["docling", "mineru", "paddleocr-vl"]).optional(),
  ),
  KNOWLEDGE_PARSER_URL: z.preprocess(emptyStringToUndefined, httpUrlSchema.optional()),
  KNOWLEDGE_PARSER_API_KEY: z.preprocess(emptyStringToUndefined, z.string().optional()),
  KNOWLEDGE_PARSER_MODE: z.enum(["fallback", "always"]).default("fallback"),
  AI_SANDBOX_ALLOWED_HOSTS: allowedHostsSchema("AI_SANDBOX_ALLOWED_HOSTS"),
  AI_MCP_ALLOWED_HOSTS: allowedHostsSchema("AI_MCP_ALLOWED_HOSTS"),
  AI_SKILL_ALLOWED_HOSTS: allowedHostsSchema("AI_SKILL_ALLOWED_HOSTS"),
  AI_OBSERVER_ALLOWED_HOSTS: allowedHostsSchema("AI_OBSERVER_ALLOWED_HOSTS"),
  OLLAMA_BASE_URL: httpOriginSchema.default(DEFAULT_OLLAMA_BASE_URL),
  AI_MODEL_ALLOWED_HOSTS: allowedHostsSchema("AI_MODEL_ALLOWED_HOSTS"),
};

function validateKnowledge(
  data: z.output<z.ZodObject<typeof agentEnvFields>>,
  ctx: z.RefinementCtx,
) {
  if (data.KNOWLEDGE_PARSER_PROVIDER && !data.KNOWLEDGE_PARSER_URL)
    ctx.addIssue({
      code: "custom",
      path: ["KNOWLEDGE_PARSER_URL"],
      message: "KNOWLEDGE_PARSER_URL is required for a Document Parser",
    });
  if (
    (data.KNOWLEDGE_PARSER_URL || data.KNOWLEDGE_PARSER_MODE === "always") &&
    !data.KNOWLEDGE_PARSER_PROVIDER
  )
    ctx.addIssue({
      code: "custom",
      path: ["KNOWLEDGE_PARSER_PROVIDER"],
      message: "KNOWLEDGE_PARSER_PROVIDER is required with KNOWLEDGE_PARSER_URL or in always mode",
    });
}

export const workerEnvSchema = z
  .object({
    ...baseEnvFields,
    ...agentEnvFields,
    ...observabilityEnvFields,
    OTEL_SERVICE_NAME: z.preprocess(
      emptyStringToUndefined,
      z.string().trim().min(1).default("tenson-worker"),
    ),
    ...mailEnvFields,
    ...optionalWorkerCryptoEnvFields,
    AUTH_SECRET: authCoreEnvFields.AUTH_SECRET.optional(),
    // A standalone Worker must never build recovery links from the API's localhost default.
    APP_URL: httpUrlSchema.optional(),
    ...workerStorageConnection.shape,
    ...scanEnvFields,
    S3_PUBLIC_ENDPOINT: storageEnvFields.S3_PUBLIC_ENDPOINT,
    S3_FORCE_PATH_STYLE: storageEnvFields.S3_FORCE_PATH_STYLE,
  })
  .superRefine((data, ctx) => {
    if (
      data.CLAMAV_HOST ||
      data.S3_PUBLIC_ENDPOINT ||
      storageKeys.some((key) => data[key] !== undefined)
    ) {
      for (const key of storageKeys) {
        if (!data[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when object storage is enabled on Worker`,
          });
        }
      }
    }

    validateKnowledge(data, ctx);
    if (hasWorkerCrypto(data)) validateFieldCryptoConfig(data, ctx);
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema> & {
  readonly dbPool: CreateDbPoolConfig;
  readonly storage?: ObjectStorageConfig;
  readonly fieldCryptoKeyRing?: FieldCryptoKeyRing;
};

export type MailAlertEnv = Pick<WorkerEnv, keyof typeof mailEnvFields>;
export type MailEnv = Omit<MailAlertEnv, "JOB_ALERT_EMAIL_TO">;

function validateAuthSecret(
  data: Pick<ApiEnv, "NODE_ENV" | "AUTH_SECRET">,
  ctx: z.RefinementCtx,
): void {
  if (data.NODE_ENV === "production" && data.AUTH_SECRET === DEV_PLACEHOLDER_AUTH_SECRET) {
    ctx.addIssue({
      code: "custom",
      path: ["AUTH_SECRET"],
      message: "AUTH_SECRET must not use the example placeholder in production",
    });
  }
}

export const seedEnvSchema = z
  .object({
    ...databaseEnvFields,
    ...seedEnvFields,
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" && data.SEED_SUPER_ADMIN_PASSWORD.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["SEED_SUPER_ADMIN_PASSWORD"],
        message: "SEED_SUPER_ADMIN_PASSWORD must be explicitly set when seeding in production",
      });
    }
  });

export type SeedEnv = z.infer<typeof seedEnvSchema> & {
  readonly dbPool: CreateDbPoolConfig;
  readonly superAdmin: {
    readonly username: string;
    readonly email: string;
    readonly password: string;
    readonly name: string;
  };
};

export const envSchema = z
  .object({
    ...baseEnvFields,
    ...observabilityEnvFields,
    ...agentObserverEnvFields,
    ...apiHttpEnvFields,
    ...authCoreEnvFields,
    ...cryptoEnvFields,
    ...storageEnvFields,
    ...scanEnvFields,
    ...mailEnvFields,
    ...agentEnvFields,
    OIDC_PROVIDERS: z
      .string()
      .default("[]")
      .transform((value, ctx): unknown => {
        try {
          return JSON.parse(value);
        } catch {
          ctx.addIssue({ code: "custom", message: "OIDC_PROVIDERS must be valid JSON" });
          return z.NEVER;
        }
      })
      .pipe(oidcProvidersSchema),
  })
  .superRefine((data, ctx) => {
    validateKnowledge(data, ctx);
    const trustedProxies = splitCommaSeparated(data.TRUSTED_PROXIES);
    const invalidCidrs = findInvalidTrustedProxyCidrs(trustedProxies);
    if (invalidCidrs.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXIES"],
        message: `Invalid IP/CIDR entries: ${invalidCidrs.join(", ")}`,
      });
    }

    validateFieldCryptoConfig(data, ctx);
    validateAuthSecret(data, ctx);

    if (data.CAPTCHA_PROVIDER === "altcha" && data.ALTCHA_HMAC_KEY.trim().length < 32) {
      ctx.addIssue({
        code: "custom",
        path: ["ALTCHA_HMAC_KEY"],
        message: "ALTCHA_HMAC_KEY must contain at least 32 characters when CAPTCHA_PROVIDER=altcha",
      });
    }

    if (
      data.CAPTCHA_PROVIDER === "turnstile" &&
      (data.NODE_ENV === "production" ||
        data.TURNSTILE_SECRET_KEY.trim() ||
        data.TURNSTILE_SITE_KEY.trim())
    ) {
      for (const key of ["TURNSTILE_SECRET_KEY", "TURNSTILE_SITE_KEY"] as const) {
        if (!data[key].trim())
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when CAPTCHA_PROVIDER=turnstile`,
          });
      }
    }
  });

export type ApiEnv = z.infer<typeof envSchema> & {
  readonly dbPool: CreateDbPoolConfig;
  readonly trustedOrigins: string[];
  readonly trustedProxies: string[] | undefined;
  readonly captcha: {
    readonly server: CaptchaConfig | null;
    readonly publicConfig: PublicCaptchaConfig;
  };
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly storage: ObjectStorageConfig;
};

type DbPoolEnv = Pick<ApiEnv, keyof typeof databaseEnvFields>;

function buildDbPoolConfigFromEnv(
  data: DbPoolEnv,
  role: "api" | "worker" | "seed",
): CreateDbPoolConfig {
  const defaultMax = role === "seed" ? 2 : role === "worker" ? 5 : DEFAULT_DB_POOL_MAX;
  const max =
    role === "worker"
      ? (data.DB_WORKER_POOL_MAX ?? data.DB_POOL_MAX ?? defaultMax)
      : (data.DB_POOL_MAX ?? defaultMax);
  const sslOptions = parseDbSslEnv({
    DB_SSL_MODE: data.DB_SSL_MODE,
    DB_SSL_CA: data.DB_SSL_CA,
    DB_SSL_REJECT_UNAUTHORIZED: data.DB_SSL_REJECT_UNAUTHORIZED,
  });
  // Validate TLS precedence & conflicts eagerly at process boot before opening any socket.
  const { ssl } = resolveDbConnectionTls(data.DATABASE_URL, sslOptions);

  return {
    max,
    ...(data.DB_POOL_MIN !== undefined ? { min: Math.min(data.DB_POOL_MIN, max) } : {}),
    idleTimeoutMillis: data.DB_IDLE_TIMEOUT_MS ?? DEFAULT_DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: data.DB_CONNECTION_TIMEOUT_MS ?? DEFAULT_DB_CONNECTION_TIMEOUT_MS,
    statement_timeout: data.DB_STATEMENT_TIMEOUT_MS ?? DEFAULT_DB_STATEMENT_TIMEOUT_MS,
    lock_timeout: data.DB_LOCK_TIMEOUT_MS ?? DEFAULT_DB_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout:
      data.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS ?? DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    sslOptions,
    ...(ssl !== undefined ? { ssl } : {}),
  };
}

function buildFieldCryptoKeyRingFromEnv(data: CryptoEnv): FieldCryptoKeyRing {
  return createFieldCryptoKeyRing({
    primaryVersion: data.FIELD_ENCRYPTION_KEY_VERSION,
    primaryKeyHex: data.FIELD_ENCRYPTION_KEY,
    legacyKeys:
      data.FIELD_ENCRYPTION_LEGACY_KEYS.trim().length > 0
        ? parseLegacyEncryptionKeys(data.FIELD_ENCRYPTION_LEGACY_KEYS)
        : {},
    blindIndexKeyHex: data.BLIND_INDEX_KEY || undefined,
    blindIndexVersion: data.BLIND_INDEX_KEY_VERSION,
    blindIndexBits: data.BLIND_INDEX_BITS,
    secondaryBlindIndex: data.BLIND_INDEX_SECONDARY_KEY,
  });
}

function buildObjectStorageConfigFromEnv(data: StorageEnv): ObjectStorageConfig {
  return {
    endpoint: data.S3_ENDPOINT,
    publicEndpoint: data.S3_PUBLIC_ENDPOINT,
    region: data.S3_REGION,
    bucket: data.S3_BUCKET,
    accessKey: data.S3_ACCESS_KEY,
    secretKey: data.S3_SECRET_KEY,
    forcePathStyle: data.S3_FORCE_PATH_STYLE,
  };
}

export function parseApiEnv(raw: Record<string, string | undefined>): ApiEnv {
  const data = parseEnv(envSchema, raw, "API");
  const trustedProxyEntries = splitCommaSeparated(data.TRUSTED_PROXIES);
  const trustedOrigins = [data.APP_URL, ...data.TRUSTED_ORIGINS].map((url) => new URL(url).origin);

  return {
    ...data,
    dbPool: buildDbPoolConfigFromEnv(data, "api"),
    trustedOrigins: Array.from(new Set(trustedOrigins)),
    trustedProxies: trustedProxyEntries.length > 0 ? trustedProxyEntries : undefined,
    captcha: resolveCaptcha(data),
    fieldCryptoKeyRing: buildFieldCryptoKeyRingFromEnv(data),
    storage: buildObjectStorageConfigFromEnv(data),
  };
}

export function parseWorkerEnv(raw: Record<string, string | undefined>): WorkerEnv {
  const data = parseEnv(workerEnvSchema, raw, "Worker");
  return {
    ...data,
    dbPool: buildDbPoolConfigFromEnv(data, "worker"),
    storage: hasWorkerStorage(data) ? buildObjectStorageConfigFromEnv(data) : undefined,
    fieldCryptoKeyRing: hasWorkerCrypto(data) ? buildFieldCryptoKeyRingFromEnv(data) : undefined,
  };
}

export function parseSeedEnv(raw: Record<string, string | undefined>): SeedEnv {
  const data = parseEnv(seedEnvSchema, raw, "Seed");
  return {
    ...data,
    dbPool: buildDbPoolConfigFromEnv(data, "seed"),
    superAdmin: {
      username: data.SEED_SUPER_ADMIN_USERNAME,
      email: data.SEED_SUPER_ADMIN_EMAIL,
      password: data.SEED_SUPER_ADMIN_PASSWORD || DEFAULT_DEV_SEED_SUPER_ADMIN_PASSWORD,
      name: data.SEED_SUPER_ADMIN_NAME,
    },
  };
}

export function loadAndParseApiEnv(): ApiEnv {
  loadWorkspaceEnvFile();
  return parseApiEnv(process.env);
}

export function loadAndParseWorkerEnv(): WorkerEnv {
  loadWorkspaceEnvFile();
  return parseWorkerEnv(process.env);
}

export function loadAndParseSeedEnv(): SeedEnv {
  loadWorkspaceEnvFile();
  return parseSeedEnv(process.env);
}

const fieldRotationEnvSchema = z
  .object({ ...databaseEnvFields, ...cryptoEnvFields })
  .superRefine(validateFieldCryptoConfig);

export function loadAndParseFieldRotationEnv() {
  loadWorkspaceEnvFile();
  const data = parseEnv(fieldRotationEnvSchema, process.env, "field rotation");
  return {
    databaseUrl: data.DATABASE_URL,
    dbPool: buildDbPoolConfigFromEnv(data, "seed"),
    fieldCryptoKeyRing: buildFieldCryptoKeyRingFromEnv(data),
  };
}

export function resolveFieldCryptoKeyRing(
  override?: FieldCryptoKeyRing,
  options?: { allowDevFallback?: boolean },
): FieldCryptoKeyRing {
  if (override) {
    return override;
  }
  if (!options?.allowDevFallback && process.env.NODE_ENV === "production") {
    throw new Error("fieldCryptoKeyRing is required when NODE_ENV=production");
  }
  return createFieldCryptoKeyRing({
    primaryVersion: "v1",
    primaryKeyHex: DEV_PLACEHOLDER_ENCRYPTION_KEY,
  });
}
