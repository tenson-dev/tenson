import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { type CaptchaConfig, findInvalidTrustedProxyCidrs } from "@workspace/auth/server";
import {
  createFieldCryptoKeyRing,
  type FieldCryptoKeyRing,
  parseLegacyEncryptionKeys,
} from "@workspace/db";
import { z } from "zod";

import type { PublicCaptchaConfig } from "./modules/auth-config/route";
import type { ObjectStorageConfig } from "./modules/storage/s3";

const DEV_PLACEHOLDER_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const DEV_PLACEHOLDER_AUTH_SECRET = "replace_with_at_least_32_chars_random_secret_dev_only";
const HEX_64_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * Loads the monorepo root `.env` file into `process.env` when present so API, standalone Worker,
 * and CLI scripts (e.g. `seed.ts`) share identical env file discovery.
 */
export function loadWorkspaceEnvFile(): void {
  const envPath = resolve(import.meta.dirname, "../../../.env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

function createBooleanStringSchema(defaultValue: boolean) {
  return z
    .union([z.boolean(), z.string()])
    .transform((value) => {
      if (typeof value === "boolean") return value;
      return value.toLowerCase() === "true" || value === "1";
    })
    .default(defaultValue);
}

const booleanTrueDefaultSchema = createBooleanStringSchema(true);
const booleanFalseDefaultSchema = createBooleanStringSchema(false);

function emptyStringToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

function formatZodIssues(prefix: string, error: z.ZodError): Error {
  const issues = error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
  return new Error(`${prefix}: ${issues}`);
}

const baseEnvFields = {
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url(),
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
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: z.url(),
};

const apiHttpEnvFields = {
  APP_URL: z.url().default("http://localhost:3000"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  CAPTCHA_PROVIDER: z.enum(["none", "turnstile", "altcha"]).default("turnstile"),
  TURNSTILE_SECRET_KEY: z.string().optional().default(""),
  TURNSTILE_SITE_KEY: z.string().optional().default(""),
  ALTCHA_HMAC_KEY: z.string().optional().default(""),
  TRUSTED_PROXIES: z.string().optional().default(""),
};

const cryptoEnvFields = {
  FIELD_ENCRYPTION_KEY: z
    .string()
    .regex(HEX_64_PATTERN, "FIELD_ENCRYPTION_KEY must be a 64-character hex string"),
  FIELD_ENCRYPTION_KEY_VERSION: z
    .string()
    .regex(/^v[1-9]\d*$/, "FIELD_ENCRYPTION_KEY_VERSION must match v<N> (e.g. v1)")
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
};

const storageEnvFields = {
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: booleanTrueDefaultSchema,
};

const seedEnvFields = {
  SEED_SUPER_ADMIN_USERNAME: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default("admin"),
  ),
  SEED_SUPER_ADMIN_EMAIL: z.preprocess(
    emptyStringToUndefined,
    z.email().default("admin@example.com"),
  ),
  SEED_SUPER_ADMIN_PASSWORD: z.string().optional().default(""),
  SEED_SUPER_ADMIN_NAME: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default("超级管理员"),
  ),
};

function resolveTurnstileCaptcha(data: {
  CAPTCHA_PROVIDER: "none" | "turnstile" | "altcha";
  TURNSTILE_SECRET_KEY: string;
  TURNSTILE_SITE_KEY: string;
}): { server: CaptchaConfig | null; publicConfig: PublicCaptchaConfig } {
  if (data.CAPTCHA_PROVIDER === "none") {
    return { server: null, publicConfig: { provider: "none", siteKey: null } };
  }
  const secretKey = data.TURNSTILE_SECRET_KEY.trim();
  if (!secretKey) {
    return { server: null, publicConfig: { provider: "none", siteKey: null } };
  }
  const siteKey = data.TURNSTILE_SITE_KEY.trim() || null;
  return {
    server: { provider: "cloudflare-turnstile", secretKey },
    publicConfig: { provider: "cloudflare-turnstile", siteKey },
  };
}

const optionalWorkerCryptoEnvFields = {
  FIELD_ENCRYPTION_KEY: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .regex(HEX_64_PATTERN, "FIELD_ENCRYPTION_KEY must be a 64-character hex string")
      .optional(),
  ),
  FIELD_ENCRYPTION_KEY_VERSION: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .regex(/^v[1-9]\d*$/, "FIELD_ENCRYPTION_KEY_VERSION must match v<N> (e.g. v1)")
      .default("v1"),
  ),
  FIELD_ENCRYPTION_LEGACY_KEYS: z.string().optional().default(""),
  BLIND_INDEX_KEY: z
    .string()
    .refine(
      (value) => value.trim().length === 0 || HEX_64_PATTERN.test(value.trim()),
      "BLIND_INDEX_KEY must be empty or a 64-character hex string",
    )
    .optional()
    .default(""),
};

const optionalWorkerStorageEnvFields = {
  S3_ENDPOINT: z.preprocess(emptyStringToUndefined, z.url().optional()),
  S3_REGION: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
  S3_BUCKET: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
  S3_ACCESS_KEY: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
  S3_SECRET_KEY: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
  S3_FORCE_PATH_STYLE: booleanTrueDefaultSchema,
};

function validateFieldCryptoConfig(
  data: {
    NODE_ENV: "development" | "test" | "production";
    FIELD_ENCRYPTION_KEY: string;
    FIELD_ENCRYPTION_KEY_VERSION: string;
    FIELD_ENCRYPTION_LEGACY_KEYS: string;
    BLIND_INDEX_KEY: string;
  },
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

  const hasKeyRotation =
    data.FIELD_ENCRYPTION_KEY_VERSION !== "v1" || Object.keys(parsedLegacyKeys).length > 0;
  if (hasKeyRotation && data.BLIND_INDEX_KEY.trim().length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["BLIND_INDEX_KEY"],
      message:
        "BLIND_INDEX_KEY is required when rotating FIELD_ENCRYPTION_KEY so existing blind-index lookups remain valid",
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
  }
}

export const workerEnvSchema = z
  .object({
    ...baseEnvFields,
    ...mailEnvFields,
    ...optionalWorkerCryptoEnvFields,
    ...optionalWorkerStorageEnvFields,
  })
  .superRefine((data, ctx) => {
    const storageFields = [
      ["S3_ENDPOINT", data.S3_ENDPOINT],
      ["S3_REGION", data.S3_REGION],
      ["S3_BUCKET", data.S3_BUCKET],
      ["S3_ACCESS_KEY", data.S3_ACCESS_KEY],
      ["S3_SECRET_KEY", data.S3_SECRET_KEY],
    ] as const;
    const anyStorageSet = storageFields.some(([, value]) => value !== undefined);
    if (anyStorageSet) {
      for (const [key, value] of storageFields) {
        if (!value) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when object storage is enabled on Worker`,
          });
        }
      }
    }

    if (data.FIELD_ENCRYPTION_KEY) {
      validateFieldCryptoConfig(
        {
          NODE_ENV: data.NODE_ENV,
          FIELD_ENCRYPTION_KEY: data.FIELD_ENCRYPTION_KEY,
          FIELD_ENCRYPTION_KEY_VERSION: data.FIELD_ENCRYPTION_KEY_VERSION,
          FIELD_ENCRYPTION_LEGACY_KEYS: data.FIELD_ENCRYPTION_LEGACY_KEYS,
          BLIND_INDEX_KEY: data.BLIND_INDEX_KEY,
        },
        ctx,
      );
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema> & {
  readonly storage?: ObjectStorageConfig;
  readonly fieldCryptoKeyRing?: FieldCryptoKeyRing;
};

export const seedEnvSchema = z
  .object({
    ...baseEnvFields,
    ...authCoreEnvFields,
    ...seedEnvFields,
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      if (data.BETTER_AUTH_SECRET === DEV_PLACEHOLDER_AUTH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["BETTER_AUTH_SECRET"],
          message: "BETTER_AUTH_SECRET must not use the example placeholder in production",
        });
      }
      if (data.SEED_SUPER_ADMIN_PASSWORD.trim().length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["SEED_SUPER_ADMIN_PASSWORD"],
          message: "SEED_SUPER_ADMIN_PASSWORD must be explicitly set when seeding in production",
        });
      }
    }
  });

export type SeedEnv = z.infer<typeof seedEnvSchema> & {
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
    ...apiHttpEnvFields,
    ...authCoreEnvFields,
    ...cryptoEnvFields,
    ...storageEnvFields,
    ...mailEnvFields,
  })
  .superRefine((data, ctx) => {
    const trustedProxies = data.TRUSTED_PROXIES.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const invalidCidrs = findInvalidTrustedProxyCidrs(trustedProxies);
    if (invalidCidrs.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXIES"],
        message: `Invalid IP/CIDR entries: ${invalidCidrs.join(", ")}`,
      });
    }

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

    const hasKeyRotation =
      data.FIELD_ENCRYPTION_KEY_VERSION !== "v1" || Object.keys(parsedLegacyKeys).length > 0;
    if (hasKeyRotation && data.BLIND_INDEX_KEY.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["BLIND_INDEX_KEY"],
        message:
          "BLIND_INDEX_KEY is required when rotating FIELD_ENCRYPTION_KEY so existing blind-index lookups remain valid",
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
          message:
            "FIELD_ENCRYPTION_LEGACY_KEYS must not use the example placeholder in production",
        });
      }
      if (data.BETTER_AUTH_SECRET === DEV_PLACEHOLDER_AUTH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["BETTER_AUTH_SECRET"],
          message: "BETTER_AUTH_SECRET must not use the example placeholder in production",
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
    }

    if (data.CAPTCHA_PROVIDER === "altcha") {
      ctx.addIssue({
        code: "custom",
        path: ["CAPTCHA_PROVIDER"],
        message:
          "CAPTCHA_PROVIDER=altcha is reserved for intranet self-hosted deployments and requires registering an ALTCHA verifier before enabling",
      });
    }

    if (
      data.NODE_ENV === "production" &&
      data.CAPTCHA_PROVIDER === "turnstile" &&
      data.TURNSTILE_SECRET_KEY.trim().length === 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["TURNSTILE_SECRET_KEY"],
        message:
          "TURNSTILE_SECRET_KEY is required in production when CAPTCHA_PROVIDER=turnstile (set CAPTCHA_PROVIDER=none to explicitly disable)",
      });
    }
  });

export type ApiEnv = z.infer<typeof envSchema> & {
  readonly trustedProxies: string[] | undefined;
  readonly captcha: {
    readonly server: CaptchaConfig | null;
    readonly publicConfig: PublicCaptchaConfig;
  };
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly storage: ObjectStorageConfig;
};

export function parseApiEnv(raw: Record<string, string | undefined>): ApiEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw formatZodIssues("Invalid API environment configuration", result.error);
  }
  const data = result.data;
  const trustedProxyEntries = data.TRUSTED_PROXIES.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const legacyKeys =
    data.FIELD_ENCRYPTION_LEGACY_KEYS.trim().length > 0
      ? parseLegacyEncryptionKeys(data.FIELD_ENCRYPTION_LEGACY_KEYS)
      : {};
  const fieldCryptoKeyRing = createFieldCryptoKeyRing({
    primaryVersion: data.FIELD_ENCRYPTION_KEY_VERSION,
    primaryKeyHex: data.FIELD_ENCRYPTION_KEY,
    legacyKeys,
    blindIndexKeyHex: data.BLIND_INDEX_KEY || undefined,
  });

  return {
    ...data,
    trustedProxies: trustedProxyEntries.length > 0 ? trustedProxyEntries : undefined,
    captcha: resolveTurnstileCaptcha(data),
    fieldCryptoKeyRing,
    storage: {
      endpoint: data.S3_ENDPOINT,
      region: data.S3_REGION,
      bucket: data.S3_BUCKET,
      accessKey: data.S3_ACCESS_KEY,
      secretKey: data.S3_SECRET_KEY,
      forcePathStyle: data.S3_FORCE_PATH_STYLE,
    },
  };
}

export function parseWorkerEnv(raw: Record<string, string | undefined>): WorkerEnv {
  const result = workerEnvSchema.safeParse(raw);
  if (!result.success) {
    throw formatZodIssues("Invalid Worker environment configuration", result.error);
  }
  const data = result.data;
  const storage: ObjectStorageConfig | undefined =
    data.S3_ENDPOINT && data.S3_REGION && data.S3_BUCKET && data.S3_ACCESS_KEY && data.S3_SECRET_KEY
      ? {
          endpoint: data.S3_ENDPOINT,
          region: data.S3_REGION,
          bucket: data.S3_BUCKET,
          accessKey: data.S3_ACCESS_KEY,
          secretKey: data.S3_SECRET_KEY,
          forcePathStyle: data.S3_FORCE_PATH_STYLE,
        }
      : undefined;

  const fieldCryptoKeyRing: FieldCryptoKeyRing | undefined = data.FIELD_ENCRYPTION_KEY
    ? createFieldCryptoKeyRing({
        primaryVersion: data.FIELD_ENCRYPTION_KEY_VERSION,
        primaryKeyHex: data.FIELD_ENCRYPTION_KEY,
        legacyKeys:
          data.FIELD_ENCRYPTION_LEGACY_KEYS.trim().length > 0
            ? parseLegacyEncryptionKeys(data.FIELD_ENCRYPTION_LEGACY_KEYS)
            : {},
        blindIndexKeyHex: data.BLIND_INDEX_KEY || undefined,
      })
    : undefined;

  return {
    ...data,
    storage,
    fieldCryptoKeyRing,
  };
}

export function parseSeedEnv(raw: Record<string, string | undefined>): SeedEnv {
  const result = seedEnvSchema.safeParse(raw);
  if (!result.success) {
    throw formatZodIssues("Invalid Seed environment configuration", result.error);
  }
  const data = result.data;
  return {
    ...data,
    superAdmin: {
      username: data.SEED_SUPER_ADMIN_USERNAME,
      email: data.SEED_SUPER_ADMIN_EMAIL,
      password: data.SEED_SUPER_ADMIN_PASSWORD.trim() || "Admin123!",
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
